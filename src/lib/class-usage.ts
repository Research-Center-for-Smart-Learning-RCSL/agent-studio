import "server-only";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { agents, classAgents, roster, rosterAgents } from "@/db/schema";
import { env } from "@/lib/env";
import { getClass, type ClassViewer } from "./classes";
import { periodBounds, type StudentCounts } from "./class-report";
import { addUp, isPermanentRefusal, parseUsage, usageRequests, type UsageItem } from "./class-usage-rules";
import { logsConfigured, logsHeadersForProjects, LogsAliasesUnavailable, LogsScopeTooLarge } from "./logs";
import { logEvent } from "./request-log";

export type ClassUsage =
  | { status: "ok"; students: StudentCounts[]; /** Nothing has been given to the class or to a student, so there was nothing to ask. */ noAgents: boolean }
  /** `rejected`: Logs refused the request itself, so asking again will not help. */
  | { status: "unconfigured" | "unavailable" | "tooLarge" | "rejected" };

const timeoutMs = 8000;

type Answer = { status: "ok"; items: UsageItem[] } | { status: "unavailable" | "rejected" };

async function askLogs(headers: Headers, body: unknown): Promise<Answer> {
  const response = await fetch(`${env.logsApi}/v1/accounts/usage`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    redirect: "manual",
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    logEvent("class_usage_failed", { reason: "http", status: response.status });
    return { status: isPermanentRefusal(response.status) ? "rejected" : "unavailable" };
  }
  const items = parseUsage(await response.json());
  if (!items) {
    logEvent("class_usage_failed", { reason: "unexpected_body" });
    return { status: "unavailable" };
  }
  return { status: "ok", items };
}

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
  // With nothing to ask there is nothing to wait for. With no agent given, no student can be told anything: a light
  // computed from nothing would say they did nothing.
  if (agentIds.length === 0) return { status: "ok", students: addUp(students, classAgentIds, ownAgentIds, []).map((s) => (s.state === "ready" ? { ...s, state: "noAgents" as const } : s)), noAgents: true };
  if (accounts.length === 0) return { status: "ok", students: addUp(students, classAgentIds, ownAgentIds, []), noAgents: false };

  const period = periodBounds(found.statsFrom, found.statsTo);
  if (!period) return { status: "unavailable" };
  try {
    const projectRows = await db.select({ projectId: agents.projectId }).from(agents).where(inArray(agents.id, agentIds));
    const requests = usageRequests(accounts, agentIds);
    if (!requests) return { status: "tooLarge" };
    const headers = await logsHeadersForProjects(viewer.email, new Set(projectRows.map((row) => row.projectId)));
    headers.set("content-type", "application/json");
    headers.set("accept-encoding", "identity");
    // Any request that fails fails the page: the figures of the others would be partial ones shown as whole.
    const answers = await Promise.all(requests.map((request) => askLogs(headers, { ...request, counted: found.countedInputs, ...period })));
    const items: UsageItem[] = [];
    for (const answer of answers) {
      if (answer.status !== "ok") return { status: answer.status };
      items.push(...answer.items);
    }
    return { status: "ok", students: addUp(students, classAgentIds, ownAgentIds, items), noAgents: false };
  } catch (error) {
    if (error instanceof LogsScopeTooLarge) return { status: "tooLarge" };
    if (error instanceof LogsAliasesUnavailable) {
      logEvent("class_usage_failed", { reason: "aliases" });
      return { status: "unavailable" };
    }
    logEvent("class_usage_failed", { reason: error instanceof Error ? error.name : typeof error });
    return { status: "unavailable" };
  }
}
