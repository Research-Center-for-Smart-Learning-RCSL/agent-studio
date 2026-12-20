import { z } from "zod";
import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";

/** Messages are fixed strings, translation keys: they reach the teacher as they are. */
export const SETTINGS_PROBLEMS = {
  noName: "請輸入班級名稱",
  nameTooLong: "班級名稱最多 80 個字",
  badName: "班級名稱含有不能使用的字元",
  badThreshold: "門檻必須是 0 到 1000 的整數",
  yellowBelowRed: "達標次數不能小於持續觀察起點",
  badDate: "日期格式不正確",
  periodReversed: "開始日期不能晚於結束日期",
  noInputKind: "至少要選一種輸入類型",
  badAgentThresholds: "Agent 門檻的設定不正確",
  agentOutOfClass: "有 Agent 已不在這個班級，請重新整理後再儲存",
} as const;

export const MAX_THRESHOLD = 1000;

export const classNameSchema = z
  .string()
  .trim()
  .min(1, SETTINGS_PROBLEMS.noName)
  .max(80, SETTINGS_PROBLEMS.nameTooLong)
  // A NUL cannot be stored by the database, and no other control character belongs in a name.
  .refine((value) => !/\p{Cc}/u.test(value), SETTINGS_PROBLEMS.badName);

const isRealDate = (value: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  // 2026-02-30 parses to March 2, so only a date that reads back the same is a real one.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const dateOrNull = z.string().refine(isRealDate, SETTINGS_PROBLEMS.badDate).nullable();
const threshold = z.number({ error: SETTINGS_PROBLEMS.badThreshold }).int(SETTINGS_PROBLEMS.badThreshold).min(0, SETTINGS_PROBLEMS.badThreshold).max(MAX_THRESHOLD, SETTINGS_PROBLEMS.badThreshold);

const agentThreshold = z.object({
  agentId: z.string().trim().min(1, SETTINGS_PROBLEMS.badAgentThresholds).max(100, SETTINGS_PROBLEMS.badAgentThresholds),
  redThreshold: threshold,
  yellowThreshold: threshold,
});

export const classSettingsSchema = z
  .object({
    name: classNameSchema,
    redThreshold: threshold,
    yellowThreshold: threshold,
    statsFrom: dateOrNull,
    statsTo: dateOrNull,
    countedInputs: z.array(z.enum(CLASS_INPUT_KINDS)).min(1, SETTINGS_PROBLEMS.noInputKind),
    /**
     * The class's own thresholds for some of its agents, all of them: an agent left out goes back to the class's.
     * Absent leaves the stored ones as they are, so a page from before this field cannot wipe them.
     */
    agentThresholds: z.array(agentThreshold, { error: SETTINGS_PROBLEMS.badAgentThresholds }).max(1000, SETTINGS_PROBLEMS.badAgentThresholds).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.yellowThreshold < value.redThreshold) ctx.addIssue({ code: "custom", path: ["yellowThreshold"], message: SETTINGS_PROBLEMS.yellowBelowRed });
    for (const [index, entry] of (value.agentThresholds ?? []).entries()) {
      if (entry.yellowThreshold < entry.redThreshold) ctx.addIssue({ code: "custom", path: ["agentThresholds", index, "yellowThreshold"], message: SETTINGS_PROBLEMS.yellowBelowRed });
    }
    if (new Set(value.agentThresholds?.map((entry) => entry.agentId)).size !== (value.agentThresholds?.length ?? 0)) {
      ctx.addIssue({ code: "custom", path: ["agentThresholds"], message: SETTINGS_PROBLEMS.badAgentThresholds });
    }
    if (value.statsFrom && value.statsTo && value.statsFrom > value.statsTo) ctx.addIssue({ code: "custom", path: ["statsTo"], message: SETTINGS_PROBLEMS.periodReversed });
  })
  // Stored once each and in the same order, so the same choice is always the same value.
  .transform((value) => ({ ...value, countedInputs: CLASS_INPUT_KINDS.filter((kind) => value.countedInputs.includes(kind)) as ClassInputKind[] }));

export type ClassSettingsInput = z.output<typeof classSettingsSchema>;

/** One agent's row of the settings form: whether the class sets its own thresholds for it, and what they are. */
export type AgentThresholdValues = { custom: boolean; redThreshold: number | null; yellowThreshold: number | null };

/**
 * The per-agent rows the settings form opens with: ticked for an agent with its own thresholds, and for the rest the
 * class's, so ticking the box begins from what the agent uses now.
 */
export function agentThresholdFormValues(
  agents: readonly { id: string; thresholds: { redThreshold: number; yellowThreshold: number } | null }[],
  classThresholds: { redThreshold: number; yellowThreshold: number },
): Record<string, AgentThresholdValues> {
  return Object.fromEntries(agents.map((agent) => [agent.id, { custom: agent.thresholds !== null, ...(agent.thresholds ?? classThresholds) }]));
}

/** The per-agent thresholds as saved: the agents whose box is ticked, in the order of the list. */
export function agentThresholdsInput(agents: readonly { id: string }[], values: Record<string, AgentThresholdValues> | undefined) {
  return agents.flatMap((agent) => {
    const entry = values?.[agent.id];
    if (!entry?.custom || entry.redThreshold === null || entry.yellowThreshold === null) return [];
    return [{ agentId: agent.id, redThreshold: entry.redThreshold, yellowThreshold: entry.yellowThreshold }];
  });
}

/** The first message of a refused input, for showing to the teacher; undefined when the input is fine. */
export function firstSettingsProblem(input: unknown): string | undefined {
  const parsed = classSettingsSchema.safeParse(input);
  return parsed.success ? undefined : parsed.error.issues[0].message;
}
