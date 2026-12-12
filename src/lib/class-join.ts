import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classes, roster, users } from "@/db/schema";
import { hashInviteCode, INVITE_CODE_PATTERN } from "./invite-code";

/**
 * What a student sees at an invite link. `invalid` covers every reason the link does not work for anyone (unknown,
 * replaced by a newer one, student removed, class archived), so the page cannot be used to find out which it was.
 */
export type InviteState =
  | { state: "invalid" }
  /** Another account is bound to this student: the teacher resets it. */
  | { state: "taken" }
  /** This account is already bound to a different student of the same class. */
  | { state: "duplicate" }
  | { state: "ready"; className: string; studentName: string }
  | { state: "bound"; className: string; studentName: string };

type Found = { view: InviteState; rosterId: string; classId: string };

async function find(email: string, code: string): Promise<Found | null> {
  if (!INVITE_CODE_PATTERN.test(code)) return null;
  const [row] = await db
    .select({ id: roster.id, classId: roster.classId, name: roster.name, boundEmail: roster.boundEmail, className: classes.name })
    .from(roster)
    .innerJoin(classes, eq(classes.id, roster.classId))
    .where(and(eq(roster.inviteHash, hashInviteCode(code)), isNull(roster.removedAt), isNull(classes.archivedAt)));
  if (!row) return null;
  const at = (view: InviteState): Found => ({ view, rosterId: row.id, classId: row.classId });
  if (row.boundEmail === email) return at({ state: "bound", className: row.className, studentName: row.name });
  if (row.boundEmail !== null) return at({ state: "taken" });
  const [other] = await db
    .select({ id: roster.id })
    .from(roster)
    .where(and(eq(roster.classId, row.classId), eq(roster.boundEmail, email), isNull(roster.removedAt)));
  if (other) return at({ state: "duplicate" });
  return at({ state: "ready", className: row.className, studentName: row.name });
}

/** Read only: what binding this account to the link would do. */
export async function lookupInvite(email: string, code: string): Promise<InviteState> {
  return (await find(email, code))?.view ?? { state: "invalid" };
}

const pgError = (error: unknown) => ((error as { cause?: unknown })?.cause ?? error) as { code?: string; constraint?: string };
const violatesBoundAccount = (error: unknown) => pgError(error).code === "23505" && pgError(error).constraint === "roster_active_bound_email_uq";
// A sign-in that outlives its user row (the session lasts hours) has no account to bind.
const hasNoAccount = (error: unknown) => pgError(error).code === "23503";

/**
 * Binds the account to the student the link belongs to. The first account to do it keeps the row: the update only
 * touches a row that has no account yet, so two accounts using one link at the same moment cannot both succeed, and
 * the class row is locked so an archive cannot slip in between the check and the write. Using the link again with the
 * same account changes nothing. The audit event has the roster row and no account, because who a student is belongs
 * to the roster.
 */
export async function bindInvite(email: string, code: string): Promise<InviteState> {
  const found = await find(email, code);
  if (found?.view.state !== "ready") return found?.view ?? { state: "invalid" };
  const { rosterId, classId } = found;
  try {
    await db.transaction(async (tx) => {
      const [locked] = await tx.select({ archivedAt: classes.archivedAt }).from(classes).where(eq(classes.id, classId)).for("update");
      if (!locked || locked.archivedAt) return;
      const [account] = await tx.select({ sub: users.googleSub }).from(users).where(eq(users.email, email));
      const updated = await tx
        .update(roster)
        .set({ boundEmail: email, boundSub: account?.sub ?? null, boundAt: new Date() })
        // The link is checked again: a teacher may have replaced it since this student's page was read.
        .where(and(eq(roster.id, rosterId), eq(roster.inviteHash, hashInviteCode(code)), isNull(roster.boundEmail), isNull(roster.removedAt)))
        .returning({ id: roster.id });
      if (updated.length === 0) return;
      await tx.insert(auditEvents).values({ actor: null, action: "roster.bind", targetType: "class", targetId: classId, detail: { rosterId } });
    });
  } catch (error) {
    if (violatesBoundAccount(error)) return { state: "duplicate" };
    if (hasNoAccount(error)) return { state: "invalid" };
    throw error;
  }
  // Whatever happened, say what is true now: bound by this account, taken by another, or no longer valid.
  return lookupInvite(email, code);
}
