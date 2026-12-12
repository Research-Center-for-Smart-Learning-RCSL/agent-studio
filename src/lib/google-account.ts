import "server-only";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { logEvent, shortMessage } from "./request-log";

/**
 * Keeps the Google account ID of a signed-in user. Signing in must never fail because of it, so every failure is
 * logged and swallowed. A failure of interest is a second Studio user whose email changed on the same Google account:
 * the unique index refuses it, and the log line (SQLSTATE 23505, no values) is how an administrator finds out.
 */
export async function recordGoogleSub(email: string, sub: string | null): Promise<void> {
  if (!sub) return;
  try {
    await db
      .update(users)
      .set({ googleSub: sub })
      .where(and(eq(users.email, email), or(isNull(users.googleSub), ne(users.googleSub, sub))));
  } catch (error) {
    logEvent("google_sub_failed", { message: shortMessage(error) });
  }
}
