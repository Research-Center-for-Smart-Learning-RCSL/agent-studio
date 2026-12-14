import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, roster } from "@/db/schema";
import { AGENT_PROBLEMS } from "./class-agent-input";
import { ClassAdminError, lockClass, reachable, type Tx } from "./class-admin";
import { STUDENT_AGENT_PROBLEMS, studentIdsSchema } from "./class-student-agent-input";
import type { ClassViewer } from "./classes";
import { env } from "./env";
import { deriveInviteCode, hashInviteCode } from "./invite-code";

type Row = { id: string; studentNo: string; name: string; bound: boolean; inviteGeneration: number; inviteHash: string };

/**
 * The code of the link a student has now, or null when there is none to show: no link made yet, or one made before
 * codes could be worked out again, or under another server key. The stored hash decides, so a code that no longer
 * opens the row is never shown.
 */
export function currentInviteCode(row: { id: string; inviteGeneration: number; inviteHash: string }): string | null {
  if (row.inviteGeneration < 1) return null;
  try {
    const code = deriveInviteCode(env.secretsKey, row.id, row.inviteGeneration);
    return hashInviteCode(code) === row.inviteHash ? code : null;
  } catch {
    return null;
  }
}

/** Values for a new roster row that already has its first link, so the teacher sees it beside the student at once. */
export function newLinkedRow(): { id: string; inviteGeneration: number; inviteHash: string } {
  const id = randomUUID();
  return { id, inviteGeneration: 1, inviteHash: hashInviteCode(deriveInviteCode(env.secretsKey, id, 1)) };
}

function parseIds(studentIds: string[]): string[] {
  const parsed = studentIdsSchema.safeParse(studentIds);
  if (!parsed.success) throw new ClassAdminError(parsed.error.issues[0].message);
  return parsed.data;
}

/** The students asked for, each of whom must be on this class's roster; one that is not refuses the whole request. */
async function rowsOf(tx: Tx, classId: string, ids: string[] | null): Promise<Row[]> {
  const found = await tx
    .select({ id: roster.id, studentNo: roster.studentNo, name: roster.name, boundEmail: roster.boundEmail, inviteGeneration: roster.inviteGeneration, inviteHash: roster.inviteHash })
    .from(roster)
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt), ids ? inArray(roster.id, ids) : undefined))
    .orderBy(sql`length(${roster.studentNo})`, asc(roster.studentNo));
  if (ids && found.length !== ids.length) throw new ClassAdminError(STUDENT_AGENT_PROBLEMS.notFound);
  return found.map((r) => ({ id: r.id, studentNo: r.studentNo, name: r.name, bound: r.boundEmail !== null, inviteGeneration: r.inviteGeneration, inviteHash: r.inviteHash }));
}

/** Gives each row its next link. The previous link of the row stops working at once, because only one hash is kept. */
async function renew(tx: Tx, rows: Row[], clearBinding: boolean): Promise<number> {
  for (const row of rows) {
    const generation = row.inviteGeneration + 1;
    await tx
      .update(roster)
      .set({ inviteHash: hashInviteCode(deriveInviteCode(env.secretsKey, row.id, generation)), inviteGeneration: generation, ...(clearBinding ? { boundEmail: null, boundSub: null, boundAt: null } : {}) })
      .where(eq(roster.id, row.id));
  }
  return rows.length;
}

/**
 * Makes a new invite link for students who have not bound an account: the chosen ones, or with `null` every one of the
 * class. With `missingOnly` a student who already has a link to show keeps it, so pressing the button again changes
 * nothing for them; without it the link is replaced and the one handed out before stops working. A student who is
 * already bound is left alone, because a new link would add nothing and the bound account is reset on purpose
 * (`resetBindings`). The links are not returned: they are read back with the roster. Counts only go to the audit log.
 */
export async function issueInvites(viewer: ClassViewer, classId: string, studentIds: string[] | null, options: { missingOnly?: boolean } = {}): Promise<{ issued: number; skipped: number }> {
  const ids = studentIds && parseIds(studentIds);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(AGENT_PROBLEMS.archived);
    const rows = await rowsOf(tx, classId, ids);
    const open = rows.filter((r) => !r.bound && (!options.missingOnly || currentInviteCode(r) === null));
    const issued = await renew(tx, open, false);
    const skipped = ids ? rows.length - open.length : 0;
    if (issued > 0) {
      await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.invite_issue", targetType: "class", targetId: classId, detail: { issued, skipped } });
    }
    return { issued, skipped };
  });
}

/**
 * Takes the bound account off the chosen students and gives each a new code, so the old link and the old account both
 * stop working. For a student who changed account, or whose link was used by someone else. Students who are not bound
 * are left alone. The audit event names the roster rows, which say nothing about who the students are.
 */
export async function resetBindings(viewer: ClassViewer, classId: string, studentIds: string[]): Promise<{ reset: number; skipped: number }> {
  const ids = parseIds(studentIds);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(AGENT_PROBLEMS.archived);
    const rows = await rowsOf(tx, classId, ids);
    const bound = rows.filter((r) => r.bound);
    const reset = await renew(tx, bound, true);
    if (reset > 0) {
      await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.reset_binding", targetType: "class", targetId: classId, detail: { reset, rosterIds: bound.map((r) => r.id) } });
    }
    return { reset, skipped: rows.length - bound.length };
  });
}
