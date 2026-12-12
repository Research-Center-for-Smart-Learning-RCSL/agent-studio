import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";

export type Light = "red" | "yellow" | "green";

/** Fewer valid interactions than the red threshold is red, fewer than the yellow threshold yellow, the rest green. */
export function lightOf(effective: number, red: number, yellow: number): Light {
  if (effective < red) return "red";
  if (effective < yellow) return "yellow";
  return "green";
}

export type StudentCounts = {
  studentNo: string;
  name: string;
  /** Valid turns by the kind of input the student gave. */
  byKind: Record<ClassInputKind, number>;
  conversations: number;
  /** Days before today of the last valid turn; null when there is none. */
  daysAgo: number | null;
};

export type ReportRow = StudentCounts & {
  /** The valid interactions the class counts: the kinds the teacher left ticked, added up. */
  effective: number;
  /** Valid interactions per conversation, one decimal; null when there is no conversation. */
  averageTurns: number | null;
  lastUsed: string | null;
  light: Light;
};

export type ReportSettings = { countedInputs: readonly ClassInputKind[]; redThreshold: number; yellowThreshold: number };

const day = (now: Date, daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);

export function reportRows(students: readonly StudentCounts[], settings: ReportSettings, now: Date): ReportRow[] {
  return students.map((student) => {
    const effective = CLASS_INPUT_KINDS.filter((kind) => settings.countedInputs.includes(kind)).reduce((sum, kind) => sum + student.byKind[kind], 0);
    return {
      ...student,
      effective,
      averageTurns: student.conversations > 0 ? Math.round((effective / student.conversations) * 10) / 10 : null,
      lastUsed: student.daysAgo === null ? null : day(now, student.daysAgo),
      light: lightOf(effective, settings.redThreshold, settings.yellowThreshold),
    };
  });
}

export function lightCounts(rows: readonly ReportRow[]): Record<Light, number> {
  const counts: Record<Light, number> = { red: 0, yellow: 0, green: 0 };
  for (const row of rows) counts[row.light] += 1;
  return counts;
}

const sample = (studentNo: string, name: string, text: number, nextButton: number, touch: number, attachment: number, conversations: number, daysAgo: number | null): StudentCounts => ({
  studentNo,
  name,
  byKind: { text, next_button: nextButton, touch, attachment },
  conversations,
  daysAgo,
});

/**
 * Made-up students for the results tab until Logs Manager can tell the accounts apart. They are not the class's
 * students, so a number cannot be read as a real one. Chosen so the default thresholds (3 and 6) show every light, both
 * edges of them, and a student whose light depends on whether the Next button is counted (S04).
 */
export const SAMPLE_STUDENTS: readonly StudentCounts[] = [
  sample("S01", "範例學生 A", 12, 8, 2, 1, 4, 0),
  sample("S02", "範例學生 B", 7, 3, 0, 0, 3, 1),
  sample("S03", "範例學生 C", 4, 2, 1, 0, 2, 2),
  sample("S04", "範例學生 D", 1, 5, 0, 0, 2, 3),
  sample("S05", "範例學生 E", 2, 2, 1, 0, 2, 4),
  sample("S06", "範例學生 F", 1, 1, 0, 0, 1, 6),
  sample("S07", "範例學生 G", 0, 0, 0, 0, 0, null),
  sample("S08", "範例學生 H", 3, 0, 0, 0, 1, 5),
  sample("S09", "範例學生 I", 5, 0, 1, 0, 2, 2),
  sample("S10", "範例學生 J", 9, 6, 0, 3, 5, 0),
];
