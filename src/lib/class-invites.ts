import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, roster } from "@/db/schema";
import { AGENT_PROBLEMS } from "./class-agent-input";
import { ClassAdminError, lockClass, reachable, type Tx } from "./class-admin";
import { STUDENT_AGENT_PROBLEMS, studentIdsSchema } from "./class-student-agent-input";
import type { ClassViewer } from "./classes";
import { hashInviteCode, newInviteCode } from "./invite-code";

/** The only time a code exists in the clear is in this value, returned to the teacher who asked for it. */
export type IssuedInvite = { studentNo: string; name: string; code: string };

type Row = { id: string; studentNo: string; name: string; bound: boolean };

function parseIds(studentIds: string[]): string[] {
  const parsed = studentIdsSchema.safeParse(studentIds);
  if (!parsed.success) throw new ClassAdminError(parsed.error.issues[0].message);
  return parsed.data;
}

/** The students asked for, each of whom must be on this class's roster; one that is not refuses the whole request. */
async function rowsOf(tx: Tx, classId: string, ids: string[] | null): Promise<Row[]> {
  const found = await tx
    .select({ id: roster.id, studentNo: roster.studentNo, name: roster.name, boundEmail: roster.boundEmail })
    .from(roster)
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt), ids ? inArray(roster.id, ids) : undefined))
    .orderBy(sql`length(${roster.studentNo})`, asc(roster.studentNo));
  if (ids && found.length !== ids.length) throw new ClassAdminError(STUDENT_AGENT_PROBLEMS.notFound);
  return found.map((r) => ({ id: r.id, studentNo: r.studentNo, name: r.name, bound: r.boundEmail !== null }));
}

/** Gives each row a new code. The previous code of the row stops working at once, because only one hash is kept. */
async function renew(tx: Tx, rows: Row[], clearBinding: boolean): Promise<IssuedInvite[]> {
  const issued: IssuedInvite[] = [];
  for (const row of rows) {
    const code = newInviteCode();
    await tx
      .update(roster)
      .set({ inviteHash: hashInviteCode(code), ...(clearBinding ? { boundEmail: null, boundSub: null, boundAt: null } : {}) })
      .where(eq(roster.id, row.id));
    issued.push({ studentNo: row.studentNo, name: row.name, code });
  }
  return issued;
}

/**
 * Makes a new invite link for students who have not bound an account: the chosen ones, or with `null` every one of the
 * class. A student who is already bound is left alone, because a new code would add nothing and the bound account is
 * reset on purpose (`resetBindings`). Links that were handed out before stop working. Counts only go to the audit log.
 */
export async function issueInvites(viewer: ClassViewer, classId: string, studentIds: string[] | null): Promise<{ invites: IssuedInvite[]; skipped: number }> {
  const ids = studentIds && parseIds(studentIds);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(AGENT_PROBLEMS.archived);
    const rows = await rowsOf(tx, classId, ids);
    const open = rows.filter((r) => !r.bound);
    const invites = await renew(tx, open, false);
    const skipped = ids ? rows.length - open.length : 0;
    if (invites.length > 0) {
      await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.invite_issue", targetType: "class", targetId: classId, detail: { issued: invites.length, skipped } });
    }
    return { invites, skipped };
  });
}

/**
 * Takes the bound account off the chosen students and gives each a new code, so the old link and the old account both
 * stop working. For a student who changed account, or whose link was used by someone else. Students who are not bound
 * are left alone. The audit event names the roster rows, which say nothing about who the students are.
 */
export async function resetBindings(viewer: ClassViewer, classId: string, studentIds: string[]): Promise<{ invites: IssuedInvite[]; skipped: number }> {
  const ids = parseIds(studentIds);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(AGENT_PROBLEMS.archived);
    const rows = await rowsOf(tx, classId, ids);
    const bound = rows.filter((r) => r.bound);
    const invites = await renew(tx, bound, true);
    if (invites.length > 0) {
      await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.reset_binding", targetType: "class", targetId: classId, detail: { reset: invites.length, rosterIds: bound.map((r) => r.id) } });
    }
    return { invites, skipped: rows.length - bound.length };
  });
}
