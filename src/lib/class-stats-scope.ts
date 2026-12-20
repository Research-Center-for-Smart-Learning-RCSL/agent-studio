import "server-only";
import { and, eq, isNull, notInArray } from "drizzle-orm";
import { db } from "@/db/client";
import { classAgents, classAgentThresholds, roster, rosterAgents } from "@/db/schema";
import type { Tx } from "./class-admin";

type Executor = typeof db | Tx;

/**
 * The agents a class's statistics cover: the class's own and those given to students still on the roster. The one place
 * that says so, for listing them, checking a saved threshold against them and pruning thresholds.
 */
export async function statsScope(executor: Executor, classId: string): Promise<{ classWide: Set<string>; students: Map<string, number> }> {
  const [ofClass, ofStudents] = await Promise.all([
    executor.select({ agentId: classAgents.agentId }).from(classAgents).where(eq(classAgents.classId, classId)),
    executor
      .select({ agentId: rosterAgents.agentId })
      .from(rosterAgents)
      .innerJoin(roster, eq(roster.id, rosterAgents.rosterId))
      .where(and(eq(roster.classId, classId), isNull(roster.removedAt))),
  ]);
  const students = new Map<string, number>();
  for (const row of ofStudents) students.set(row.agentId, (students.get(row.agentId) ?? 0) + 1);
  return { classWide: new Set(ofClass.map((row) => row.agentId)), students };
}

export async function statsAgentIds(executor: Executor, classId: string): Promise<Set<string>> {
  const scope = await statsScope(executor, classId);
  return new Set([...scope.classWide, ...scope.students.keys()]);
}

/**
 * Drops the class's own thresholds for agents it no longer covers. Called in the transaction of every change that can
 * take an agent out of a class, so thresholds never come back unseen when the agent is given again later.
 */
export async function pruneAgentThresholds(executor: Executor, classId: string): Promise<void> {
  const ids = [...(await statsAgentIds(executor, classId))];
  await executor
    .delete(classAgentThresholds)
    .where(and(eq(classAgentThresholds.classId, classId), ids.length ? notInArray(classAgentThresholds.agentId, ids) : undefined));
}
