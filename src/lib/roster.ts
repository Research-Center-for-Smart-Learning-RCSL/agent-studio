import "server-only";
import { and, asc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classes, roster } from "@/db/schema";
import { ForbiddenError } from "./forbidden";
import { claimPendingBindings } from "./class-join";
import { currentInviteCode, newLinkedRow } from "./class-invites";
import { logEvent, shortMessage } from "./request-log";
import { getClass, type ClassViewer } from "./classes";
import { pruneAgentThresholds } from "./class-stats-scope";
import { countPlan, normalizeStudentNo, parseEmail, planRoster, PROBLEMS, studentProblem, type ParsedRow, type PlannedRow, type PlanCounts } from "./roster-import";

export type RosterStudent = {
  id: string;
  studentNo: string;
  name: string;
  bound: boolean;
  /** The email the teacher gave for a student who has not signed in yet; null once bound. */
  pendingEmail: string | null;
  /** The code of the link to give the student, or null when none is to be shown (bound, or no link made yet). */
  inviteCode: string | null;
};

/** The class if the person teaches it or administers, otherwise a refusal. Changes also refuse an archived class (see applyRoster). */
async function editableClass(viewer: ClassViewer, classId: string) {
  const found = await getClass(viewer, classId);
  if (!found) throw new ForbiddenError();
  return found;
}

export async function listRoster(viewer: ClassViewer, classId: string): Promise<RosterStudent[]> {
  await editableClass(viewer, classId);
  const rows = await db
    .select({ id: roster.id, studentNo: roster.studentNo, name: roster.name, boundEmail: roster.boundEmail, pendingEmail: roster.pendingEmail, inviteGeneration: roster.inviteGeneration, inviteHash: roster.inviteHash })
    .from(roster)
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt)))
    // Shorter numbers first, so numeric student numbers sort as numbers.
    .orderBy(sql`length(${roster.studentNo})`, asc(roster.studentNo));
  return rows.map((r) => {
    const bound = r.boundEmail !== null;
    return { id: r.id, studentNo: r.studentNo, name: r.name, bound, pendingEmail: bound ? null : r.pendingEmail, inviteCode: bound ? null : currentInviteCode(r) };
  });
}

async function currentStudents(executor: Pick<typeof db, "select">, classId: string): Promise<Map<string, string>> {
  const rows = await executor.select({ studentNo: roster.studentNo, name: roster.name }).from(roster).where(and(eq(roster.classId, classId), isNull(roster.removedAt)));
  return new Map(rows.map((r) => [r.studentNo, r.name]));
}

/** What an import would do, without changing anything. */
export async function previewRoster(viewer: ClassViewer, classId: string, rows: ParsedRow[], options: { existingIsError?: boolean } = {}): Promise<{ plan: PlannedRow[]; counts: PlanCounts }> {
  const found = await editableClass(viewer, classId);
  // Say so now rather than only when the teacher confirms.
  if (found.archivedAt) throw new RosterImportError("班級已封存，不能修改名單");
  const plan = planRoster(rows, await currentStudents(db, classId), options);
  return { plan, counts: countPlan(plan) };
}

export class RosterImportError extends Error {}

/**
 * Applies an import all or nothing: any row with a problem refuses the whole thing. The class row is locked so two
 * imports into one class cannot both decide a student number is new. A student already in the class keeps their
 * binding; only the name changes.
 */
export async function applyRoster(viewer: ClassViewer, classId: string, rows: ParsedRow[], options: { existingIsError?: boolean } = {}): Promise<PlanCounts> {
  const found = await editableClass(viewer, classId);
  return db.transaction(async (tx) => {
    const [locked] = await tx.select({ archivedAt: classes.archivedAt }).from(classes).where(eq(classes.id, found.id)).for("update");
    if (!locked || locked.archivedAt) throw new RosterImportError("班級已封存，不能修改名單");
    const plan = planRoster(rows, await currentStudents(tx, classId), options);
    const counts = countPlan(plan);
    if (counts.error > 0) {
      // One row is a form entry, so say what is wrong with it; a paste is checked in the preview, row by row.
      const only = plan.length === 1 ? plan[0].reason : undefined;
      throw new RosterImportError(only ?? "貼上的內容有錯誤，請先修正");
    }
    if (counts.add + counts.rename === 0) return counts;

    const added = plan.filter((r) => r.action === "add");
    if (added.length) await tx.insert(roster).values(added.map((r) => ({ classId, studentNo: r.studentNo, name: r.name, ...newLinkedRow() })));
    for (const r of plan.filter((p) => p.action === "rename")) {
      await tx.update(roster).set({ name: r.name }).where(and(eq(roster.classId, classId), eq(roster.studentNo, r.studentNo), isNull(roster.removedAt)));
    }
    // Counts only: student numbers and names are personal data and stay out of the audit log.
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.import", targetType: "class", targetId: classId, detail: { added: counts.add, renamed: counts.rename } });
    return counts;
  });
}

/** Removing a student only sets removedAt, so the history that points at the row stays meaningful. */
export async function removeStudent(viewer: ClassViewer, classId: string, studentId: string): Promise<void> {
  const found = await editableClass(viewer, classId);
  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ archivedAt: classes.archivedAt }).from(classes).where(eq(classes.id, found.id)).for("update");
    if (!locked || locked.archivedAt) throw new RosterImportError("班級已封存，不能修改名單");
    const removed = await tx
      .update(roster)
      .set({ removedAt: new Date() })
      .where(and(eq(roster.id, studentId), eq(roster.classId, classId), isNull(roster.removedAt)))
      .returning({ id: roster.id });
    if (removed.length === 0) throw new RosterImportError("找不到這位學生");
    await pruneAgentThresholds(tx, classId);
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.remove", targetType: "class", targetId: classId, detail: { rosterId: studentId } });
  });
}

/** Binding what the teacher expects, now when the account already exists. A failure leaves the student waiting for the sign-in. */
async function claimNow(email: string | null) {
  if (!email) return;
  await claimPendingBindings(email).catch((error) => logEvent("claim_pending_failed", { message: shortMessage(error) }));
}

/** Whether another student of the class already has this email, waiting or bound; `except` is the student being changed. */
async function emailInUse(tx: Pick<typeof db, "select">, classId: string, email: string, except?: string): Promise<boolean> {
  const rows = await tx
    .select({ id: roster.id })
    .from(roster)
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt), or(eq(roster.pendingEmail, email), eq(roster.boundEmail, email)), except ? ne(roster.id, except) : undefined))
    .limit(1);
  return rows.length > 0;
}

/**
 * Adds one student by hand, with the email of the account they will use when the teacher knows it. The student number
 * must be new: a number already there is a mistake to point out, not a rename. The first sign-in with the email binds
 * the student (see claimPendingBindings), and does so at once if that account already exists. The new student has a link
 * from the start.
 */
export async function addStudent(viewer: ClassViewer, classId: string, input: { studentNo: string; name: string; email?: string }): Promise<PlanCounts> {
  const found = await editableClass(viewer, classId);
  const email = parseEmail(input.email ?? "");
  const counts = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ archivedAt: classes.archivedAt }).from(classes).where(eq(classes.id, found.id)).for("update");
    if (!locked || locked.archivedAt) throw new RosterImportError("班級已封存，不能修改名單");
    const [row] = planRoster([{ line: 1, studentNo: input.studentNo.trim(), name: input.name.trim() }], await currentStudents(tx, classId), { existingIsError: true });
    if (row.action === "error") throw new RosterImportError(row.reason!);
    if (email.problem) throw new RosterImportError(email.problem);
    if (email.email && (await emailInUse(tx, classId, email.email))) throw new RosterImportError(PROBLEMS.emailTaken);
    await tx.insert(roster).values({ classId, studentNo: row.studentNo, name: row.name, pendingEmail: email.email, ...newLinkedRow() });
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.import", targetType: "class", targetId: classId, detail: { added: 1, renamed: 0, ...(email.email ? { withEmail: 1 } : {}) } });
    return countPlan([row]);
  });
  await claimNow(email.email);
  return counts;
}

export type StudentEdit = { studentNo: string; name: string; email: string };

/**
 * Changes a student's number, name and the email the teacher expects them to use, all or nothing. The number keeps the
 * rules of an import (and may not be one another student has); the email can be given or cleared only while no account
 * is bound, because a bound account is replaced by resetting the binding. The binding and the link are left as they
 * are. The audit event says which fields changed and holds no value.
 */
export async function updateStudent(viewer: ClassViewer, classId: string, studentId: string, input: StudentEdit): Promise<void> {
  const found = await editableClass(viewer, classId);
  const email = parseEmail(input.email);
  const edited: ParsedRow = { line: 1, studentNo: normalizeStudentNo(input.studentNo), name: input.name.trim() };
  const problem = studentProblem(edited) ?? email.problem;
  if (problem) throw new RosterImportError(problem);
  const pending = await db.transaction(async (tx) => {
    const [locked] = await tx.select({ archivedAt: classes.archivedAt }).from(classes).where(eq(classes.id, found.id)).for("update");
    if (!locked || locked.archivedAt) throw new RosterImportError("班級已封存，不能修改名單");
    const [row] = await tx
      .select({ studentNo: roster.studentNo, name: roster.name, boundEmail: roster.boundEmail, pendingEmail: roster.pendingEmail })
      .from(roster)
      .where(and(eq(roster.id, studentId), eq(roster.classId, classId), isNull(roster.removedAt)));
    if (!row) throw new RosterImportError(PROBLEMS.notFound);
    if (edited.studentNo !== row.studentNo) {
      const [clash] = await tx.select({ id: roster.id }).from(roster).where(and(eq(roster.classId, classId), eq(roster.studentNo, edited.studentNo), isNull(roster.removedAt), ne(roster.id, studentId)));
      if (clash) throw new RosterImportError(PROBLEMS.exists);
    }
    if (row.boundEmail && email.email) throw new RosterImportError(PROBLEMS.alreadyBound);
    const nextPending = row.boundEmail ? null : email.email;
    if (nextPending && nextPending !== row.pendingEmail && (await emailInUse(tx, classId, nextPending, studentId))) throw new RosterImportError(PROBLEMS.emailTaken);
    const changed = [
      ...(edited.studentNo !== row.studentNo ? ["studentNo"] : []),
      ...(edited.name !== row.name ? ["name"] : []),
      ...(nextPending !== row.pendingEmail ? ["email"] : []),
    ];
    if (changed.length === 0) return null;
    await tx.update(roster).set({ studentNo: edited.studentNo, name: edited.name, pendingEmail: nextPending }).where(eq(roster.id, studentId));
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.update", targetType: "class", targetId: classId, detail: { rosterId: studentId, changed } });
    return nextPending;
  });
  await claimNow(pending);
}
