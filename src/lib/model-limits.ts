import { z } from "zod";
import type { AgentSettings } from "../db/schema";

/**
 * What a model accepts for the settings OpenAI is strict about. A missing key means nobody has measured it, so
 * nothing is enforced; `null` means the model rejects the setting; a range or a list is what it accepts.
 * Measured by scripts/probe-model-limits.py and kept with each preset (docs/design.md, Model limits).
 */
export type Range = { min: number; max: number };
export type ModelLimits = {
  temperature?: Range | null;
  top_p?: Range | null;
  reasoning_effort?: string[] | null;
  verbosity?: string[] | null;
};

const rangeSchema = z
  .strictObject({ min: z.number().finite(), max: z.number().finite() })
  .refine((r) => r.min <= r.max, "最小值不可大於最大值");
const choicesSchema = z.array(z.string().trim().min(1).max(40)).min(1).max(12).refine((l) => new Set(l).size === l.length, "選項不可重複");

export const modelLimitsSchema = z.strictObject({
  temperature: rangeSchema.nullish(),
  top_p: rangeSchema.nullish(),
  reasoning_effort: choicesSchema.nullish(),
  verbosity: choicesSchema.nullish(),
});

/** Validates what an administrator submits or what is loaded; an empty object or nothing means "no limits". */
export function parseModelLimits(input: unknown): ModelLimits | null {
  if (input === null || input === undefined) return null;
  const parsed = modelLimitsSchema.safeParse(input);
  if (!parsed.success) throw new Error(`模型限制格式不正確：${parsed.error.issues[0].path.join(".") || "(根)"} ${parsed.error.issues[0].message}`);
  const limits: ModelLimits = {};
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) (limits as Record<string, unknown>)[key] = value;
  }
  return Object.keys(limits).length ? limits : null;
}

/** Case-insensitive, like the cost warning, so a hand-typed "GPT-6-Luna" gets the same limits as the preset. */
export function limitsOf(model: string, presets: readonly { model: string; limits?: ModelLimits | null }[]): ModelLimits | null {
  const wanted = model.trim().toLowerCase();
  return presets.find((p) => p.model.toLowerCase() === wanted)?.limits ?? null;
}

export type Field = "temperature" | "top_p" | "reasoning.effort" | "text.verbosity";
export type Problem = "unsupported" | "range" | "choice";

function current(settings: AgentSettings, field: Field): unknown {
  switch (field) {
    case "temperature": return settings.temperature ?? null;
    case "top_p": return settings.top_p ?? null;
    case "reasoning.effort": return (settings.reasoning as Record<string, unknown> | null | undefined)?.effort ?? null;
    case "text.verbosity": return (settings.text as Record<string, unknown> | null | undefined)?.verbosity ?? null;
  }
}

function allowed(limits: ModelLimits | null, field: Field): Range | string[] | null | undefined {
  if (!limits) return undefined;
  switch (field) {
    case "temperature": return limits.temperature;
    case "top_p": return limits.top_p;
    case "reasoning.effort": return limits.reasoning_effort;
    case "text.verbosity": return limits.verbosity;
  }
}

/** What is wrong with one setting for this model, or null; a setting that is not set is never wrong. */
export function problemWith(settings: AgentSettings, field: Field, limits: ModelLimits | null): Problem | null {
  const value = current(settings, field);
  const rule = allowed(limits, field);
  if (value === null || value === undefined || rule === undefined) return null;
  if (rule === null) return "unsupported";
  if (Array.isArray(rule)) return typeof value === "string" && rule.includes(value) ? null : "choice";
  return typeof value === "number" && value >= rule.min && value <= rule.max ? null : "range";
}

export const FIELDS: Field[] = ["temperature", "top_p", "reasoning.effort", "text.verbosity"];

/** Plain Chinese for the server's error; the editor shows the same facts through its own translated text. */
export function limitViolations(settings: AgentSettings, limits: ModelLimits | null, model: string): string[] {
  const out: string[] = [];
  for (const field of FIELDS) {
    const problem = problemWith(settings, field, limits);
    if (!problem) continue;
    const rule = allowed(limits, field);
    if (problem === "unsupported") out.push(`${model} 不支援 ${field}`);
    else if (Array.isArray(rule)) out.push(`${field} 只能是 ${rule.join("、")}`);
    else if (rule) out.push(`${field} 必須介於 ${rule.min} 與 ${rule.max} 之間`);
  }
  return out;
}

export type Change = { field: Field; from: unknown; to: unknown };

/**
 * Settings carried over to another model: a setting the model rejects is removed, a number outside its range is
 * moved to the nearest bound, and a choice it does not offer is removed. `changes` says what happened, for the editor to tell.
 */
export function applyLimits(settings: AgentSettings, limits: ModelLimits | null): { settings: AgentSettings; changes: Change[] } {
  const next: AgentSettings = { ...settings };
  const changes: Change[] = [];
  for (const field of FIELDS) {
    const problem = problemWith(next, field, limits);
    if (!problem) continue;
    const from = current(next, field);
    const rule = allowed(limits, field);
    let to: unknown = null;
    if (problem === "range" && rule && !Array.isArray(rule) && typeof from === "number") to = Math.min(rule.max, Math.max(rule.min, from));
    changes.push({ field, from, to });
    if (field === "temperature") next.temperature = to as number | null;
    else if (field === "top_p") next.top_p = to as number | null;
    else {
      const key = field === "reasoning.effort" ? "reasoning" : "text";
      const inner = { ...((next[key] as Record<string, unknown> | null | undefined) ?? {}) };
      delete inner[field === "reasoning.effort" ? "effort" : "verbosity"];
      next[key] = Object.keys(inner).length ? inner : null;
    }
  }
  return { settings: next, changes };
}

/** "0 到 0.98" style text for a range, used under the field. */
export function rangeText(range: Range): string {
  return `${range.min} – ${range.max}`;
}
