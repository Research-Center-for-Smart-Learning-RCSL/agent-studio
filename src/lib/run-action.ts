import "server-only";
import { z } from "zod";
import { ForbiddenError } from "@/lib/authz";
import { logEvent, shortMessage } from "@/lib/request-log";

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
    return { ok: false, error: (error as Error).message };
  }
}
