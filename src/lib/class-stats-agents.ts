import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { agents, classAgents, classAgentThresholds, projects, roster, rosterAgents } from "@/db/schema";
import { reachable } from "./class-admin";
import type { Thresholds } from "./class-report";
import type { ClassViewer } from "./classes";

export type StatsAgent = {
  id: string;
  name: string;
  projectName: string;
  /** Given to the whole class; otherwise only to single students. */
  classWide: boolean;
  /** How many students on the roster have it as their own, whether or not the class has it too. */
  students: number;
  /** The class's own thresholds for this agent; null uses the class's. */
  thresholds: Thresholds | null;
};

/**
 * The agents a class's statistics can look at: the class's own and the ones given to students still on the roster,
 * each once. Thresholds kept for an agent the class no longer has are left out. Visible to every teacher of the class.
 */
export async function listStatsAgents(viewer: ClassViewer, classId: string): Promise<StatsAgent[]> {
  await reachable(viewer, classId);
  return statsAgents(classId);
}

/** listStatsAgents without the check, for callers that have made it. */
export async function statsAgents(classId: string): Promise<StatsAgent[]> {
  const [ofClass, ofStudents, overrides] = await Promise.all([
    db.select({ agentId: classAgents.agentId }).from(classAgents).where(eq(classAgents.classId, classId)),
    db
      .select({ agentId: rosterAgents.agentId })
      .from(rosterAgents)
      .innerJoin(roster, eq(roster.id, rosterAgents.rosterId))
      .where(and(eq(roster.classId, classId), isNull(roster.removedAt))),
    db.select().from(classAgentThresholds).where(eq(classAgentThresholds.classId, classId)),
  ]);
  const classWide = new Set(ofClass.map((row) => row.agentId));
  const students = new Map<string, number>();
  for (const row of ofStudents) students.set(row.agentId, (students.get(row.agentId) ?? 0) + 1);
  const ids = new Set([...classWide, ...students.keys()]);
  if (ids.size === 0) return [];
  const thresholds = new Map(overrides.map((row) => [row.agentId, { redThreshold: row.redThreshold, yellowThreshold: row.yellowThreshold }]));
  const named = await db
    .select({ id: agents.id, name: agents.name, projectName: projects.name })
    .from(agents)
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .where(inArray(agents.id, [...ids]))
    .orderBy(asc(agents.name), asc(projects.name), asc(agents.id));
  return named.map((row) => ({ ...row, classWide: classWide.has(row.id), students: students.get(row.id) ?? 0, thresholds: thresholds.get(row.id) ?? null }));
}
