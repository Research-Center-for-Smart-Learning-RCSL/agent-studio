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

export const classSettingsSchema = z
  .object({
    name: classNameSchema,
    redThreshold: threshold,
    yellowThreshold: threshold,
    statsFrom: dateOrNull,
    statsTo: dateOrNull,
    countedInputs: z.array(z.enum(CLASS_INPUT_KINDS)).min(1, SETTINGS_PROBLEMS.noInputKind),
  })
  .superRefine((value, ctx) => {
    if (value.yellowThreshold < value.redThreshold) ctx.addIssue({ code: "custom", path: ["yellowThreshold"], message: SETTINGS_PROBLEMS.yellowBelowRed });
    if (value.statsFrom && value.statsTo && value.statsFrom > value.statsTo) ctx.addIssue({ code: "custom", path: ["statsTo"], message: SETTINGS_PROBLEMS.periodReversed });
  })
  // Stored once each and in the same order, so the same choice is always the same value.
  .transform((value) => ({ ...value, countedInputs: CLASS_INPUT_KINDS.filter((kind) => value.countedInputs.includes(kind)) as ClassInputKind[] }));

export type ClassSettingsInput = z.output<typeof classSettingsSchema>;

/** The first message of a refused input, for showing to the teacher; undefined when the input is fine. */
export function firstSettingsProblem(input: unknown): string | undefined {
  const parsed = classSettingsSchema.safeParse(input);
  return parsed.success ? undefined : parsed.error.issues[0].message;
}
