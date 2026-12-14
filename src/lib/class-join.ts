import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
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
        .set({ boundEmail: email, boundSub: account?.sub ?? null, boundAt: new Date(), pendingEmail: null })
        // The link is checked again: a teacher may have replaced it since this student's page was read.
        .where(and(eq(roster.id, rosterId), eq(roster.inviteHash, hashInviteCode(code)), isNull(roster.boundEmail), isNull(roster.removedAt)))
        .returning({ id: roster.id });
      if (updated.length === 0) return;
      // Another student of this class waiting for the same account can never be claimed now, so it stops waiting.
      await tx.update(roster).set({ pendingEmail: null }).where(and(eq(roster.classId, classId), eq(roster.pendingEmail, email), isNull(roster.removedAt)));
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

/**
 * Binds the account to every student whose teacher gave this email in advance, so such a student needs no link. It runs
 * when the account signs in, and when a teacher adds the email of an account that already exists. Only a student of
 * an active class who has no account yet is claimed, and never when this account already holds another student of the
 * same class; that student stays waiting. An account that has never signed in has no Google ID yet (an administrator
 * can add one by email), and a row bound without it would never count in the usage results, so it waits for the sign-in. Several students cannot wait for one email in a class (a unique index).
 * Returns how many were bound. The audit event has the roster row and no account, as for a link.
 */
export async function claimPendingBindings(email: string): Promise<number> {
  return db.transaction(async (tx) => {
    // The class rows are locked in a fixed order, as every roster change locks its class, so an archive cannot slip in
    // between the check and the write and two such statements cannot wait on each other.
    await tx.execute(sql`
      select c.id from classes c
      where c.archived_at is null
        and c.id in (select r.class_id from roster r where r.pending_email = ${email} and r.bound_email is null and r.removed_at is null)
      order by c.id for update`);
    const claimed = await tx.execute<{ id: string; class_id: string }>(sql`
      update roster r
      set bound_email = u.email, bound_sub = u.google_sub, bound_at = now(), pending_email = null
      from users u, classes c
      where u.email = ${email} and u.google_sub is not null and c.id = r.class_id and c.archived_at is null
        and r.pending_email = u.email and r.bound_email is null and r.removed_at is null
        and not exists (select 1 from roster o where o.class_id = r.class_id and o.bound_email = u.email and o.removed_at is null)
      returning r.id, r.class_id`);
    for (const row of claimed.rows) {
      await tx.insert(auditEvents).values({ actor: null, action: "roster.bind", targetType: "class", targetId: row.class_id, detail: { rosterId: row.id, via: "email" } });
    }
    return claimed.rows.length;
  });
}
