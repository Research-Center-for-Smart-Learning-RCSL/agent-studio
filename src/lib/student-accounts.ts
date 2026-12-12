import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";

/**
 * Accounts that exist only because a student was bound to a class: bound to a roster row that is not removed, and
 * neither an administrator nor holding any membership. A teacher who has just signed in and has no access yet is not
 * one, so the administrator who has to grant it still sees them. Used to keep hundreds of students out of the member
 * list.
 */
export async function studentOnlyEmails(): Promise<Set<string>> {
  const result = await db.execute<{ email: string }>(sql`
    select r.bound_email as email
    from roster r
    join users u on u.email = r.bound_email
    where r.removed_at is null
      and u.is_admin = false
      and not exists (select 1 from memberships m where m.user_email = u.email)`);
  return new Set(result.rows.map((row) => row.email));
}
