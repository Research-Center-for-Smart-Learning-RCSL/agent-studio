import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";

export type Light = "red" | "yellow" | "green";

/** Fewer valid interactions than the red threshold is red, fewer than the yellow threshold yellow, the rest green. */
export function lightOf(effective: number, red: number, yellow: number): Light {
  if (effective < red) return "red";
  if (effective < yellow) return "yellow";
  return "green";
}

/** The interaction counts one status covers, both ends included; `to` is null for no upper end. */
export type LightRange = { from: number; to: number | null };

/**
 * The counts each status covers under two thresholds, the same boundaries as lightOf. A status the thresholds leave
 * empty is null: a red threshold of 0 has no "needs attention", equal thresholds no "keep watching".
 */
export function lightRanges(red: number, yellow: number): Record<Light, LightRange | null> {
  return {
    red: red > 0 ? { from: 0, to: red - 1 } : null,
    yellow: yellow > red ? { from: red, to: yellow - 1 } : null,
    green: { from: yellow, to: null },
  };
}

/**
 * Logs can look up a row with a known Google account and an assigned agent. A row with no agent has zero
 * interactions and no light. Unbound rows and rows with an unknown account have no figures or light. `notAssigned` is
 * only in a report on one agent: the student can be looked up but was not given that agent, so there is nothing to count.
 */
export type StudentState = "unbound" | "noAccount" | "noAgents" | "notAssigned" | "ready";

/** What a student did, with every agent they may use or with one of them. */
export type Figures = {
  /** Valid turns by the kind of input the student gave. */
  byKind: Record<ClassInputKind, number>;
  conversations: number;
  /** The Taipei calendar day (YYYY-MM-DD) of the last valid turn; null when there is none. */
  lastUsed: string | null;
};

export type StudentCounts = Figures & {
  rosterId: string;
  studentNo: string;
  name: string;
  state: StudentState;
  /**
   * The same figures for each agent the student may use, the class's and their own, zeros included. Only a student who
   * can be looked up has any; the keys are then exactly the agents the totals cover.
   */
  byAgent: Record<string, Figures>;
};

/** A row as the tab and the file show it. It leaves the per-agent figures out, as `targets` already says what they mean; only the comparison (`MatrixRow`) carries them. */
export type ReportRow = Omit<StudentCounts, "byAgent"> & {
  /** The valid interactions the class counts: the kinds the teacher left ticked, added up. */
  effective: number;
  /** Valid interactions per conversation, one decimal; null when there is no conversation. */
  averageTurns: number | null;
  /** Null for a student who cannot be looked up, since no light would be true. */
  light: Light | null;
  /**
   * In the report on every agent: how many of the student's agents reached their target (each agent's own
   * thresholds), out of how many they have. Null in a report on one agent and for a student with no light.
   */
  targets: { met: number; of: number } | null;
};

export type Thresholds = { redThreshold: number; yellowThreshold: number };

export type ReportSettings = Thresholds & {
  countedInputs: readonly ClassInputKind[];
  /** A class's own thresholds for some of its agents; an agent not here uses the class's. */
  agentThresholds?: ReadonlyMap<string, Thresholds>;
};

/** The class's own thresholds by agent, as the report takes them, from a list that has them or null for each agent. */
export function agentThresholdMap(agents: readonly { id: string; thresholds: Thresholds | null }[]): Map<string, Thresholds> {
  return new Map(agents.flatMap((agent) => (agent.thresholds ? [[agent.id, agent.thresholds] as const] : [])));
}

/** The thresholds a report on this agent uses: the class's own for it, or the class's. */
export function thresholdsFor(settings: ReportSettings, agentId: string): Thresholds {
  return settings.agentThresholds?.get(agentId) ?? { redThreshold: settings.redThreshold, yellowThreshold: settings.yellowThreshold };
}

const countedOf = (figures: Figures, counted: readonly ClassInputKind[]) =>
  CLASS_INPUT_KINDS.filter((kind) => counted.includes(kind)).reduce((sum, kind) => sum + figures.byKind[kind], 0);

const noFigures = (): Figures => ({ byKind: Object.fromEntries(CLASS_INPUT_KINDS.map((kind) => [kind, 0])) as Record<ClassInputKind, number>, conversations: 0, lastUsed: null });

/**
 * The report's rows: on every agent the student may use (`agentId` null), or on one. On every agent the light compares
 * the total with the class's thresholds; on one agent it compares that agent's figures with its own thresholds, and a
 * student who was not given that agent has neither figures nor light.
 */
export function reportRows(students: readonly StudentCounts[], settings: ReportSettings, agentId: string | null = null): ReportRow[] {
  return students.map(({ byAgent, ...student }) => {
    let row: Omit<StudentCounts, "byAgent"> = student;
    let thresholds: Thresholds = settings;
    if (agentId !== null) {
      // An own property only: an id such as "constructor" must not find the prototype.
      const figures = Object.hasOwn(byAgent, agentId) ? byAgent[agentId] : undefined;
      const assigned = student.state === "ready" && figures !== undefined;
      row = assigned
        ? { ...student, ...figures }
        : { ...student, ...noFigures(), state: student.state === "ready" || student.state === "noAgents" ? "notAssigned" : student.state };
      thresholds = thresholdsFor(settings, agentId);
    }
    const effective = countedOf(row, settings.countedInputs);
    const light = row.state === "ready" ? lightOf(effective, thresholds.redThreshold, thresholds.yellowThreshold) : null;
    let targets: ReportRow["targets"] = null;
    if (agentId === null && light !== null) {
      const agents = Object.entries(byAgent);
      const met = agents.filter(([id, figures]) => countedOf(figures, settings.countedInputs) >= thresholdsFor(settings, id).yellowThreshold).length;
      targets = { met, of: agents.length };
    }
    return {
      ...row,
      effective,
      averageTurns: row.conversations > 0 ? Math.round((effective / row.conversations) * 10) / 10 : null,
      light,
      targets,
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

/** One agent for one student in the comparison: that agent's count and its status, or null when the student was not given it. */
export type MatrixCell = { effective: number; light: Light } | null;

export type MatrixRow = Pick<ReportRow, "rosterId" | "studentNo" | "name" | "state" | "light" | "targets"> & {
  /** For every agent compared, keyed by id. Empty for a student who cannot be looked up, who has no figures at all. */
  cells: Record<string, MatrixCell>;
};

/**
 * The comparison of every agent side by side (issue #97): one row per student, one cell per agent with that agent's count
 * against its own thresholds. The row also keeps the overall status and the targets count of the overview, from the
 * same rule, so the two views never disagree.
 */
export function matrixRows(students: readonly StudentCounts[], settings: ReportSettings, agentIds: readonly string[]): MatrixRow[] {
  const overview = reportRows(students, settings);
  return students.map((student, index) => {
    const { rosterId, studentNo, name, state, light, targets } = overview[index];
    const countable = state === "ready" || state === "noAgents";
    // Built with fromEntries, which defines each key, so an id like "__proto__" stays a key and never a prototype.
    const cells: Record<string, MatrixCell> = Object.fromEntries(
      countable
        ? agentIds.map((agentId): [string, MatrixCell] => {
            const figures = state === "ready" && Object.hasOwn(student.byAgent, agentId) ? student.byAgent[agentId] : undefined;
            if (!figures) return [agentId, null];
            const effective = countedOf(figures, settings.countedInputs);
            const { redThreshold, yellowThreshold } = thresholdsFor(settings, agentId);
            return [agentId, { effective, light: lightOf(effective, redThreshold, yellowThreshold) }];
          })
        : [],
    );
    return { rosterId, studentNo, name, state, light, targets, cells };
  });
}

/**
 * For each agent, how many students reached its target out of those who were given it and can be counted. `of` is 0
 * when nobody can be: the rate is then unknown, not 0%.
 */
export function matrixAttainment(rows: readonly MatrixRow[], agentIds: readonly string[]): Record<string, { met: number; of: number }> {
  return Object.fromEntries(
    agentIds.map((agentId) => {
      const cells = rows.map((row) => (Object.hasOwn(row.cells, agentId) ? row.cells[agentId] : null)).filter((cell): cell is NonNullable<MatrixCell> => cell !== null);
      return [agentId, { met: cells.filter((cell) => cell.light === "green").length, of: cells.length }];
    }),
  );
}
