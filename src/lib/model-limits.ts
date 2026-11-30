import { z } from "zod";
import type { AgentSettings } from "../db/schema";

/**
 * What a model accepts for the settings OpenAI is strict about. A missing key means nobody has measured it, so
 * nothing is enforced; `null` means the model takes nothing beyond the always-accepted values; a range or a list is
 * what it accepts. Measured by scripts/probe-model-limits.py and kept with each preset (docs/design.md, Model limits).
 *
 * Sampling depends on reasoning: the GPT-6 models take any temperature or top_p only while reasoning.effort is "none",
 * and with every other effort, or none set, only their default values. `sampling_efforts` lists the efforts that free
 * the sampling settings and `always` the values accepted whatever the effort.
 */
export type Range = { min: number; max: number };
export type ModelLimits = {
  temperature?: Range | null;
  top_p?: Range | null;
  reasoning_effort?: string[] | null;
  verbosity?: string[] | null;
  sampling_efforts?: string[];
  always?: { temperature?: number[]; top_p?: number[] };
};

const rangeSchema = z
  .strictObject({ min: z.number().finite(), max: z.number().finite() })
  .refine((r) => r.min <= r.max, "最小值不可大於最大值");
const choicesSchema = z.array(z.string().trim().min(1).max(40)).min(1).max(12).refine((l) => new Set(l).size === l.length, "選項不可重複");
const valuesSchema = z.array(z.number().finite()).max(10);

export const modelLimitsSchema = z.strictObject({
  temperature: rangeSchema.nullish(),
  top_p: rangeSchema.nullish(),
  reasoning_effort: choicesSchema.nullish(),
  verbosity: choicesSchema.nullish(),
  sampling_efforts: choicesSchema.optional(),
  always: z.strictObject({ temperature: valuesSchema.optional(), top_p: valuesSchema.optional() }).optional(),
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
export type Problem = "unsupported" | "range" | "choice" | "effort";
type SamplingField = "temperature" | "top_p";

function current(settings: AgentSettings, field: Field): unknown {
  switch (field) {
    case "temperature": return settings.temperature ?? null;
    case "top_p": return settings.top_p ?? null;
    case "reasoning.effort": return (settings.reasoning as Record<string, unknown> | null | undefined)?.effort ?? null;
    case "text.verbosity": return (settings.text as Record<string, unknown> | null | undefined)?.verbosity ?? null;
  }
}

export type Availability =
  | { state: "unknown" }
  | { state: "never" }
  | { state: "needs-effort"; efforts: string[]; range: Range }
  | { state: "free"; range: Range };

/** Whether a sampling setting can be changed now: it depends on the model's limits and on the chosen reasoning effort. */
export function availability(field: SamplingField, settings: AgentSettings, limits: ModelLimits | null): Availability {
  const rule = limits?.[field];
  if (limits === null || rule === undefined) return { state: "unknown" };
  if (rule === null) return { state: "never" };
  const efforts = limits.sampling_efforts;
  if (efforts) {
    const effort = current(settings, "reasoning.effort");
    if (typeof effort !== "string" || !efforts.includes(effort)) return { state: "needs-effort", efforts, range: rule };
  }
  return { state: "free", range: rule };
}

/** The exact values a sampling setting takes while it cannot be freely changed (the model's defaults). */
export function fixedValues(field: SamplingField, limits: ModelLimits | null): number[] {
  return limits?.always?.[field] ?? [];
}

function alwaysAccepted(field: SamplingField, value: unknown, limits: ModelLimits | null): boolean {
  return typeof value === "number" && (limits?.always?.[field]?.includes(value) ?? false);
}

/** What is wrong with one setting for this model, or null; a setting that is not set is never wrong. */
export function problemWith(settings: AgentSettings, field: Field, limits: ModelLimits | null): Problem | null {
  const value = current(settings, field);
  if (value === null || value === undefined || limits === null) return null;
  if (field === "temperature" || field === "top_p") {
    if (alwaysAccepted(field, value, limits)) return null;
    const a = availability(field, settings, limits);
    if (a.state === "unknown") return null;
    if (a.state === "never") return "unsupported";
    if (a.state === "needs-effort") return "effort";
    return typeof value === "number" && value >= a.range.min && value <= a.range.max ? null : "range";
  }
  const rule = field === "reasoning.effort" ? limits.reasoning_effort : limits.verbosity;
  if (rule === undefined) return null;
  if (rule === null) return "unsupported";
  return typeof value === "string" && rule.includes(value) ? null : "choice";
}

// The effort comes first: it decides whether the sampling settings are free at all.
export const FIELDS: Field[] = ["reasoning.effort", "text.verbosity", "temperature", "top_p"];

/** Plain Chinese for the server's error; the editor shows the same facts through its own translated text. */
export function limitViolations(settings: AgentSettings, limits: ModelLimits | null, model: string): string[] {
  const out: string[] = [];
  for (const field of FIELDS) {
    const problem = problemWith(settings, field, limits);
    if (!problem || !limits) continue;
    if (problem === "unsupported") out.push(`${model} 不支援 ${field}`);
    else if (problem === "effort") out.push(`${field} 只有在 reasoning.effort 為 ${(limits.sampling_efforts ?? []).join("、")} 時才能設定`);
    else if (problem === "choice") out.push(`${field} 只能是 ${((field === "reasoning.effort" ? limits.reasoning_effort : limits.verbosity) ?? []).join("、")}`);
    else {
      const range = limits[field as SamplingField];
      if (range) out.push(`${field} 必須介於 ${range.min} 與 ${range.max} 之間`);
    }
  }
  return out;
}

export type Change = { field: Field; from: unknown; to: unknown };

/**
 * Settings carried to another model or another effort: a setting that is not accepted is removed, a number outside
 * its range is moved to the nearest bound. `changes` says what happened, for the editor to tell.
 */
export function applyLimits(settings: AgentSettings, limits: ModelLimits | null): { settings: AgentSettings; changes: Change[] } {
  let next: AgentSettings = { ...settings };
  const changes: Change[] = [];
  for (const field of FIELDS) {
    const problem = problemWith(next, field, limits);
    if (!problem) continue;
    const from = current(next, field);
    let to: unknown = null;
    if (problem === "range" && limits && (field === "temperature" || field === "top_p") && typeof from === "number") {
      const range = limits[field];
      if (range) to = Math.min(range.max, Math.max(range.min, from));
    }
    changes.push({ field, from, to });
    if (field === "temperature") next = { ...next, temperature: to as number | null };
    else if (field === "top_p") next = { ...next, top_p: to as number | null };
    else {
      const key = field === "reasoning.effort" ? "reasoning" : "text";
      const inner = { ...((next[key] as Record<string, unknown> | null | undefined) ?? {}) };
      delete inner[field === "reasoning.effort" ? "effort" : "verbosity"];
      next = { ...next, [key]: Object.keys(inner).length ? inner : null };
    }
  }
  return { settings: next, changes };
}

/** "0 – 0.98" style text for a range, used under the field. */
export function rangeText(range: Range): string {
  return `${range.min} – ${range.max}`;
}
