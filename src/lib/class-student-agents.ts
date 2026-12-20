import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { agents, auditEvents, projects, roster, rosterAgents } from "@/db/schema";
import { AGENT_PROBLEMS, agentIdSchema } from "./class-agent-input";
import { ClassAdminError, lockClass, reachable, type Tx } from "./class-admin";
import { assignable, problemOf, type AgentProblem } from "./class-agents";
import { STUDENT_AGENT_PROBLEMS, studentIdsSchema } from "./class-student-agent-input";
import { pruneAgentThresholds } from "./class-stats-scope";
import type { ClassViewer } from "./classes";

export type StudentAgent = { rosterId: string; agentId: string; name: string; problem: AgentProblem };

/**
 * The agents given to single students of a class, with the ones that can no longer be used marked. Visible to every
 * teacher of the class. The agents the whole class has are not here; they are in `listAssignedAgents`.
 */
export async function listStudentAgents(viewer: ClassViewer, classId: string): Promise<StudentAgent[]> {
  await reachable(viewer, classId);
  const rows = await db
    .select({
      rosterId: rosterAgents.rosterId,
      agentId: agents.id,
      name: agents.name,
      archivedAt: agents.archivedAt,
      publishedVersion: agents.publishedVersion,
      projectActive: projects.active,
    })
    .from(rosterAgents)
    .innerJoin(roster, eq(roster.id, rosterAgents.rosterId))
    .innerJoin(agents, eq(agents.id, rosterAgents.agentId))
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt)))
    .orderBy(asc(agents.name), asc(agents.id));
  return rows.map(({ archivedAt, publishedVersion, projectActive, ...row }) => ({ ...row, problem: problemOf({ archivedAt, publishedVersion, projectActive }) }));
}

/** Every id must be a student of this class who is still on the roster; one that is not refuses the whole change. */
async function checkStudents(tx: Tx, classId: string, ids: string[]) {
  const found = await tx.select({ id: roster.id }).from(roster).where(and(eq(roster.classId, classId), isNull(roster.removedAt), inArray(roster.id, ids)));
  if (found.length !== ids.length) throw new ClassAdminError(STUDENT_AGENT_PROBLEMS.notFound);
}

function parse(studentIds: string[], agentId: string) {
  const agent = agentIdSchema.safeParse(agentId);
  if (!agent.success) throw new ClassAdminError(AGENT_PROBLEMS.badAgent);
  const students = studentIdsSchema.safeParse(studentIds);
  if (!students.success) throw new ClassAdminError(students.error.issues[0].message);
  return { agent: agent.data, students: students.data };
}

/**
 * Gives an agent to the chosen students, all or none. The agent must be usable and, unless the person administers, in a
 * project they have a role in; that is checked now and not again, as for the whole class. Students who already have it
 * are left as they are. An archived class refuses. The audit event keeps the agent and counts, never who.
 */
export async function assignStudentAgents(viewer: ClassViewer, classId: string, studentIds: string[], agentId: string): Promise<{ added: number }> {
  const input = parse(studentIds, agentId);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(STUDENT_AGENT_PROBLEMS.archived);
    if (!(await assignable(tx, viewer, input.agent))) throw new ClassAdminError(AGENT_PROBLEMS.notAssignable);
    await checkStudents(tx, classId, input.students);
    const inserted = await tx
      .insert(rosterAgents)
      .values(input.students.map((rosterId) => ({ rosterId, agentId: input.agent })))
      .onConflictDoNothing()
      .returning({ id: rosterAgents.rosterId });
    if (inserted.length > 0) {
      await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.agent_add", targetType: "class", targetId: classId, detail: { agent: input.agent, students: input.students.length, added: inserted.length } });
    }
    return { added: inserted.length };
  });
}

/** Takes an agent away from the chosen students, all or none. Any teacher of the class may, whoever gave it. */
export async function unassignStudentAgents(viewer: ClassViewer, classId: string, studentIds: string[], agentId: string): Promise<{ removed: number }> {
  const input = parse(studentIds, agentId);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(STUDENT_AGENT_PROBLEMS.archived);
    await checkStudents(tx, classId, input.students);
    const deleted = await tx
      .delete(rosterAgents)
      .where(and(inArray(rosterAgents.rosterId, input.students), eq(rosterAgents.agentId, input.agent)))
      .returning({ id: rosterAgents.rosterId });
    if (deleted.length > 0) {
      await pruneAgentThresholds(tx, classId);
      await tx.insert(auditEvents).values({ actor: viewer.email, action: "roster.agent_remove", targetType: "class", targetId: classId, detail: { agent: input.agent, students: input.students.length, removed: deleted.length } });
    }
    return { removed: deleted.length };
  });
}
