import "server-only";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, users } from "@/db/schema";
import { ForbiddenError } from "./forbidden";

export const APP_ACCESS_VALUES = ["full", "class"] as const;
export type AppAccess = (typeof APP_ACCESS_VALUES)[number];

export const isAppAccess = (value: unknown): value is AppAccess => APP_ACCESS_VALUES.includes(value as AppAccess);

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Pick<typeof db, "execute">;

/** Whether the account has Studio access (administrator or any membership) and is a student of a class that is open. */
async function standing(reader: Reader, email: string) {
  const result = await reader.execute<{ app_access: string; staff: boolean; bound: boolean }>(sql`
    select u.app_access,
           (u.is_admin or exists (select 1 from memberships m where m.user_email = u.email)) as staff,
           exists (
             select 1 from roster r join classes c on c.id = r.class_id
             where r.bound_email = u.email and r.removed_at is null and c.archived_at is null
           ) as bound
    from users u where u.email = ${email}`);
  return result.rows[0];
}

/**
 * The choice an account may make, or null when it has none: only someone with Studio access who is also a student of
 * a class has one. A student without access is always limited to the class, and a person who is not a student has
 * nothing to limit.
 */
export async function appAccessChoice(email: string): Promise<{ mode: AppAccess } | null> {
  const row = await standing(db, email);
  if (!row || !row.staff || !row.bound) return null;
  // The column holds only the two values, so a read value is one of them.
  return { mode: row.app_access as AppAccess };
}

/**
 * Sets how the account appears to the chat app. Refused unless it has a choice at this moment, since a stored value
 * on an account without one would limit it the day it is bound. Writing the value it already has does nothing and
 * leaves no audit event.
 */
export async function setAppAccess(email: string, mode: unknown): Promise<{ mode: AppAccess; changed: boolean }> {
  if (!isAppAccess(mode)) throw new Error("invalid app access");
  return db.transaction(async (tx: Tx) => {
    // The row is locked so two requests from one person cannot both see the old value and both write an audit event.
    await tx.select({ email: users.email }).from(users).where(eq(users.email, email)).for("update");
    const row = await standing(tx, email);
    if (!row || !row.staff || !row.bound) throw new ForbiddenError();
    if (row.app_access === mode) return { mode, changed: false };
    await tx.update(users).set({ appAccess: mode }).where(eq(users.email, email));
    await tx.insert(auditEvents).values({ actor: email, action: "user.app_access", targetType: "user", targetId: email, detail: { from: row.app_access, to: mode } });
    return { mode, changed: true };
  });
}
