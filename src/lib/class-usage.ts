import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { agents, classAgents, roster, rosterAgents } from "@/db/schema";
import { env } from "@/lib/env";
import { getClass, type ClassViewer } from "./classes";
import { periodBounds, type StudentCounts } from "./class-report";
import { addUp, parseUsage } from "./class-usage-rules";
import { logsConfigured, logsHeadersForProjects, LogsScopeTooLarge } from "./logs";
import { logEvent } from "./request-log";

export type ClassUsage =
  | { status: "ok"; students: StudentCounts[]; /** Nothing has been given to the class or to a student, so there was nothing to ask. */ noAgents: boolean }
  | { status: "unconfigured" | "unavailable" | "tooLarge" };

const timeoutMs = 8000;

/**
 * What each student of a class did with the agents the class, or the student, was given, over the class's reporting
 * period. Null when the person does not teach the class. Logs is asked once, with the students' accounts, and may be
 * slow or away: the page opens either way, and says so.
 */
export async function getClassUsage(viewer: ClassViewer, classId: string): Promise<ClassUsage | null> {
  const found = await getClass(viewer, classId);
  if (!found) return null;
  if (!logsConfigured()) return { status: "unconfigured" };

  const students = await db
    .select({ rosterId: roster.id, studentNo: roster.studentNo, name: roster.name, boundEmail: roster.boundEmail, boundSub: roster.boundSub })
    .from(roster)
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt)))
    // Shorter numbers first, so numeric student numbers sort as numbers.
    .orderBy(sql`length(${roster.studentNo})`, asc(roster.studentNo));
  const ofClass = await db.select({ agentId: classAgents.agentId }).from(classAgents).where(eq(classAgents.classId, classId));
  const ofStudents = students.length
    ? await db.select({ rosterId: rosterAgents.rosterId, agentId: rosterAgents.agentId }).from(rosterAgents).where(inArray(rosterAgents.rosterId, students.map((s) => s.rosterId)))
    : [];
  const classAgentIds = new Set(ofClass.map((row) => row.agentId));
  const ownAgentIds = new Map<string, Set<string>>();
  for (const row of ofStudents) ownAgentIds.set(row.rosterId, (ownAgentIds.get(row.rosterId) ?? new Set<string>()).add(row.agentId));

  const agentIds = [...new Set([...classAgentIds, ...ofStudents.map((row) => row.agentId)])];
  const accounts = [...new Set(students.flatMap((s) => (s.boundEmail !== null && s.boundSub !== null ? [s.boundSub] : [])))];
  // With nothing to ask there is nothing to wait for: every figure is zero.
  if (agentIds.length === 0 || accounts.length === 0) return { status: "ok", students: addUp(students, classAgentIds, ownAgentIds, []), noAgents: agentIds.length === 0 };

  const period = periodBounds(found.statsFrom, found.statsTo);
  if (!period) return { status: "unavailable" };
  try {
    const projectRows = await db.select({ projectId: agents.projectId }).from(agents).where(inArray(agents.id, agentIds));
    const headers = await logsHeadersForProjects(viewer.email, new Set(projectRows.map((row) => row.projectId)));
    headers.set("content-type", "application/json");
    headers.set("accept-encoding", "identity");
    const response = await fetch(`${env.logsApi}/v1/accounts/usage`, {
      method: "POST",
      headers,
      body: JSON.stringify({ accounts, agents: agentIds, counted: found.countedInputs, ...period }),
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      logEvent("class_usage_failed", { reason: "http", status: response.status });
      return { status: "unavailable" };
    }
    const items = parseUsage(await response.json());
    if (!items) {
      logEvent("class_usage_failed", { reason: "unexpected_body" });
      return { status: "unavailable" };
    }
    return { status: "ok", students: addUp(students, classAgentIds, ownAgentIds, items), noAgents: false };
  } catch (error) {
    if (error instanceof LogsScopeTooLarge) return { status: "tooLarge" };
    logEvent("class_usage_failed", { reason: error instanceof Error ? error.name : typeof error });
    return { status: "unavailable" };
  }
}
