import "server-only";
import { z } from "zod";
import { ForbiddenError } from "@/lib/forbidden";
import { isDatabaseError, logEvent, shortMessage } from "@/lib/request-log";

export type ActionResult<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

export async function runAction<T>(action: string, fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (error instanceof ForbiddenError) {
      logEvent("action_failed", { action, kind: "forbidden" });
      return { ok: false, error: "沒有權限" };
    }
    if (error instanceof z.ZodError) {
      logEvent("action_failed", { action, kind: "validation", message: shortMessage(error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) });
      return { ok: false, error: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    }
    // redirect() and notFound() must propagate.
    if (error && typeof error === "object" && "digest" in error) throw error;
    logEvent("action_failed", { action, kind: "error", message: shortMessage(error) });
    // A database error message holds the SQL and every parameter, that is, what the caller typed and table names.
    if (error instanceof Error && isDatabaseError(error)) return { ok: false, error: "資料庫發生錯誤，請稍後再試" };
    return { ok: false, error: (error as Error).message };
  }
}
