import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classes, roster } from "@/db/schema";
import { ForbiddenError } from "./forbidden";
import { getClass, type ClassViewer } from "./classes";
import { countPlan, planRoster, type ParsedRow, type PlannedRow, type PlanCounts } from "./roster-import";

export type RosterStudent = { id: string; studentNo: string; name: string; bound: boolean };

/**
 * A fresh invite code is made for every new row but never kept or shown: only this hash is stored. The page that
 * issues invite links will replace the hash and show the new code once, which is the only time it exists.
 */
const unissuedInviteHash = () => createHash("sha256").update(randomBytes(32)).digest("hex");

/** The class if the person teaches it or administers, otherwise a refusal. Changes also refuse an archived class (see applyRoster). */
async function editableClass(viewer: ClassViewer, classId: string) {
  const found = await getClass(viewer, classId);
  if (!found) throw new ForbiddenError();
  return found;
}

export async function listRoster(viewer: ClassViewer, classId: string): Promise<RosterStudent[]> {
  await editableClass(viewer, classId);
  const rows = await db
    .select({ id: roster.id, studentNo: roster.studentNo, name: roster.name, boundEmail: roster.boundEmail })
    .from(roster)
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt)))
    // Shorter numbers first, so numeric student numbers sort as numbers.
    .orderBy(sql`length(${roster.studentNo})`, asc(roster.studentNo));
  return rows.map((r) => ({ id: r.id, studentNo: r.studentNo, name: r.name, bound: r.boundEmail !== null }));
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
    if (added.length) await tx.insert(roster).values(added.map((r) => ({ classId, studentNo: r.studentNo, name: r.name, inviteHash: unissuedInviteHash() })));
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
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.remove", targetType: "class", targetId: classId, detail: { rosterId: studentId } });
  });
}
