import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";

export type Light = "red" | "yellow" | "green";

/** Fewer valid interactions than the red threshold is red, fewer than the yellow threshold yellow, the rest green. */
export function lightOf(effective: number, red: number, yellow: number): Light {
  if (effective < red) return "red";
  if (effective < yellow) return "yellow";
  return "green";
}

/**
 * Where a roster row stands. Only a student with a Google account whose id is known can be looked up in Logs, which
 * knows people by that id and by nothing else, and only when some agent was given to the class or the student, since
 * with none there is nothing to count; the others have no figures and no light.
 */
export type StudentState = "unbound" | "noAccount" | "noAgents" | "ready";

export type StudentCounts = {
  rosterId: string;
  studentNo: string;
  name: string;
  state: StudentState;
  /** Valid turns by the kind of input the student gave. */
  byKind: Record<ClassInputKind, number>;
  conversations: number;
  /** The Taipei calendar day (YYYY-MM-DD) of the last valid turn; null when there is none. */
  lastUsed: string | null;
};

export type ReportRow = StudentCounts & {
  /** The valid interactions the class counts: the kinds the teacher left ticked, added up. */
  effective: number;
  /** Valid interactions per conversation, one decimal; null when there is no conversation. */
  averageTurns: number | null;
  /** Null for a student who cannot be looked up, since no light would be true. */
  light: Light | null;
};

export type ReportSettings = { countedInputs: readonly ClassInputKind[]; redThreshold: number; yellowThreshold: number };

export function reportRows(students: readonly StudentCounts[], settings: ReportSettings): ReportRow[] {
  return students.map((student) => {
    const effective = CLASS_INPUT_KINDS.filter((kind) => settings.countedInputs.includes(kind)).reduce((sum, kind) => sum + student.byKind[kind], 0);
    return {
      ...student,
      effective,
      averageTurns: student.conversations > 0 ? Math.round((effective / student.conversations) * 10) / 10 : null,
      light: student.state === "ready" ? lightOf(effective, settings.redThreshold, settings.yellowThreshold) : null,
    };
  });
}

export function lightCounts(rows: readonly ReportRow[]): Record<Light, number> {
  const counts: Record<Light, number> = { red: 0, yellow: 0, green: 0 };
  for (const row of rows) if (row.light) counts[row.light] += 1;
  return counts;
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The calendar date, or null when it is not a real one (YYYY-MM-DD). */
function parseDay(text: string): Date | null {
  const match = DAY.exec(text);
  if (!match) return null;
  const at = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return at.toISOString().slice(0, 10) === text ? at : null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * The reporting period as the times Logs asks for. Days are Taipei days, which have no daylight saving: the period starts
 * at 00:00 of its first day and ends before 00:00 of the day after its last, so both ends are inclusive. An open end is
 * left out. Null when a date is not a real one, which the database does not let through.
 */
export function periodBounds(from: string | null, to: string | null): { since?: string; until?: string } | null {
  const bounds: { since?: string; until?: string } = {};
  if (from !== null) {
    if (!parseDay(from)) return null;
    bounds.since = `${from}T00:00:00+08:00`;
  }
  if (to !== null) {
    const day = parseDay(to);
    if (!day) return null;
    const next = new Date(day.getTime() + 86_400_000);
    bounds.until = `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}T00:00:00+08:00`;
  }
  return bounds;
}
