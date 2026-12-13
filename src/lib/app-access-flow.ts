import type { AppAccess } from "./app-access";

export type ChoiceOutcome = { kind: "none" } | { kind: "saved"; mode: AppAccess } | { kind: "failed"; error: string };

/** What choosing `next` while `current` is shown comes to: nothing to save, saved, or refused with the reason. */
export async function submitChoice(
  current: AppAccess,
  next: AppAccess,
  save: (mode: AppAccess) => Promise<{ ok: true } | { ok: false; error: string }>,
): Promise<ChoiceOutcome> {
  if (next === current) return { kind: "none" };
  const result = await save(next);
  return result.ok ? { kind: "saved", mode: next } : { kind: "failed", error: result.error };
}
