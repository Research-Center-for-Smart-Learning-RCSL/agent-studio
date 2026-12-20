import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { agents, auditEvents, classAgents, organizations, projects } from "@/db/schema";
import { AGENT_PROBLEMS, agentIdSchema } from "./class-agent-input";
import { ClassAdminError, lockClass, reachable, type Tx } from "./class-admin";
import { pruneAgentThresholds } from "./class-stats-scope";
import type { ClassViewer } from "./classes";

export type AgentChoice = {
  id: string;
  name: string;
  projectName: string;
  organizationName: string;
  projectId: string;
  organizationId: string;
};

/** Why an assigned agent cannot be used by the class right now; null when it can. */
export type AgentProblem = "archived" | "unpublished" | "projectInactive" | null;

export type AssignedAgent = AgentChoice & { problem: AgentProblem };

/**
 * An agent a class can use: published, not archived, in an active project. The same rule decides what can be assigned
 * and what an assigned agent is reported as.
 */
const usable = sql`(${agents.archivedAt} is null and ${agents.publishedVersion} is not null and ${projects.active})`;

/**
 * Projects a person has any role in, directly or through an organization. Raw SQL with aliases: unqualified columns
 * inside a subquery would bind to the outer table.
 */
const reachableProject = (email: string) =>
  sql`exists (select 1 from memberships m where m.user_email = ${email} and (m.project_id = ${projects.id} or m.organization_id = ${projects.organizationId}))`;

export const choiceColumns = {
  id: agents.id,
  name: agents.name,
  projectName: projects.name,
  organizationName: organizations.name,
  projectId: projects.id,
  organizationId: organizations.id,
};

export function problemOf(row: { archivedAt: Date | null; publishedVersion: number | null; projectActive: boolean }): AgentProblem {
  if (row.archivedAt) return "archived";
  if (row.publishedVersion === null) return "unpublished";
  if (!row.projectActive) return "projectInactive";
  return null;
}

/** The agents of a class, with the ones that can no longer be used marked. Visible to every teacher of the class. */
export async function listAssignedAgents(viewer: ClassViewer, classId: string): Promise<AssignedAgent[]> {
  await reachable(viewer, classId);
  const rows = await db
    .select({ ...choiceColumns, archivedAt: agents.archivedAt, publishedVersion: agents.publishedVersion, projectActive: projects.active })
    .from(classAgents)
    .innerJoin(agents, eq(agents.id, classAgents.agentId))
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .where(eq(classAgents.classId, classId))
    .orderBy(asc(organizations.name), asc(projects.name), asc(agents.name), asc(agents.id));
  return rows.map(({ archivedAt, publishedVersion, projectActive, ...choice }) => ({ ...choice, problem: problemOf({ archivedAt, publishedVersion, projectActive }) }));
}

/**
 * What the person may add: usable agents from the projects they have a role in (an administrator, all of them), minus
 * the ones the class already has.
 */
export async function listAssignableAgents(viewer: ClassViewer, classId: string): Promise<AgentChoice[]> {
  await reachable(viewer, classId);
  return db
    .select(choiceColumns)
    .from(agents)
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .where(
      and(
        usable,
        viewer.isAdmin ? undefined : reachableProject(viewer.email),
        sql`not exists (select 1 from class_agents ca where ca.class_id = ${classId} and ca.agent_id = ${agents.id})`,
      ),
    )
    .orderBy(asc(organizations.name), asc(projects.name), asc(agents.name), asc(agents.id));
}

/** Whether the person may give this agent to a class or a student: usable, and in a project they have a role in unless they administer. */
export async function assignable(tx: Tx, viewer: ClassViewer, agentId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: agents.id })
    .from(agents)
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .where(and(eq(agents.id, agentId), usable, viewer.isAdmin ? undefined : reachableProject(viewer.email)));
  return rows.length > 0;
}

/**
 * Gives a class an agent. It must be usable and, unless the person is an administrator, in a project they have a role
 * in; that is checked now and not again, so a class keeps an agent after the person who added it loses their role.
 * Adding one the class already has changes nothing. An archived class refuses.
 */
export async function assignAgent(viewer: ClassViewer, classId: string, agentId: string): Promise<{ added: boolean }> {
  const id = agentIdSchema.safeParse(agentId);
  if (!id.success) throw new ClassAdminError(AGENT_PROBLEMS.badAgent);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(AGENT_PROBLEMS.archived);
    if (!(await assignable(tx, viewer, id.data))) throw new ClassAdminError(AGENT_PROBLEMS.notAssignable);
    const inserted = await tx.insert(classAgents).values({ classId, agentId: id.data }).onConflictDoNothing().returning({ id: classAgents.agentId });
    if (inserted.length === 0) return { added: false };
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "class.agent_add", targetType: "class", targetId: classId, detail: { agent: id.data } });
    return { added: true };
  });
}

/** Takes an agent away from a class. Any teacher may, whoever added it and whatever their own roles are. */
export async function unassignAgent(viewer: ClassViewer, classId: string, agentId: string): Promise<{ removed: boolean }> {
  const id = agentIdSchema.safeParse(agentId);
  if (!id.success) throw new ClassAdminError(AGENT_PROBLEMS.badAgent);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(AGENT_PROBLEMS.archived);
    const deleted = await tx.delete(classAgents).where(and(eq(classAgents.classId, classId), eq(classAgents.agentId, id.data))).returning({ id: classAgents.agentId });
    if (deleted.length === 0) return { removed: false };
    await pruneAgentThresholds(tx, classId);
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "class.agent_remove", targetType: "class", targetId: classId, detail: { agent: id.data } });
    return { removed: true };
  });
}
