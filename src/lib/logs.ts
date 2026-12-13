import "server-only";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { agents, organizations, projects } from "@/db/schema";
import type { CurrentUser } from "@/lib/authz";
import { parseUsageTurns, summarizeUsage, TtlCache, usagePageSize, usageWindowDays, type AgentUsage } from "@/lib/agent-usage";
import { env } from "@/lib/env";
import { logEvent } from "@/lib/request-log";
import {
  encodeScope, logsCaller, maxScopeHeaderLength, parseLogsAgents, projectAliases, readsEverything,
  type LogsAgentRef, type ScopeAliases, type ScopeFilterInput, type ScopeProject,
} from "@/lib/logs-scope";

export function logsConfigured(): boolean {
  return Boolean(env.logsApi && env.logsServiceToken);
}

export class LogsScopeTooLarge extends Error {}

/** The spellings Logs holds could not be read, so a scope built without them might leave a project's turns out. */
export class LogsAliasesUnavailable extends Error {}

const aliasTimeoutMs = 3000;
const aliasHitMs = 300_000;
// A failure is remembered briefly so that a stalled Logs does not delay every request.
const aliasMissMs = 30_000;
type AliasSources = { until: number; logsAgents: LogsAgentRef[]; agentProject: Map<string, string>; /** The read behind these lists failed; they are the last good ones, or none. */ failed: boolean };
let aliasSources: AliasSources | null = null;
// Requests that arrive while the lists are being read wait for that one read instead of starting their own.
let aliasLoading: Promise<AliasSources> | null = null;

/** Forgets the cached agent lists, so a test starts from nothing. */
export function resetScopeAliasCache() {
  aliasSources = null;
  aliasLoading = null;
}

async function loadAliasSources(token: string, email: string): Promise<AliasSources> {
  try {
    const response = await fetch(`${env.logsApi}/v1/agents`, {
      headers: { "x-studio-token": token, "x-studio-user": email, "x-studio-admin": "1", "accept-encoding": "identity" },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(aliasTimeoutMs),
    });
    if (!response.ok) throw new Error(`http ${response.status}`);
    const logsAgents = parseLogsAgents(await response.json());
    if (!logsAgents) throw new Error("unexpected_body");
    const owned = await db.select({ id: agents.id, projectId: agents.projectId }).from(agents);
    return { until: Date.now() + aliasHitMs, logsAgents, agentProject: new Map(owned.map((row) => [row.id, row.projectId])), failed: false };
  } catch (error) {
    logEvent("logs_scope_failed", { reason: error instanceof Error ? error.message : typeof error });
    // The last good lists stay in use: they can only name spellings that still pass the checks against fresh project rows.
    return { until: Date.now() + aliasMissMs, logsAgents: aliasSources?.logsAgents ?? [], agentProject: aliasSources?.agentProject ?? new Map(), failed: true };
  }
}

/**
 * The other spellings Logs holds for the given projects. Logs names projects as it captured them while Studio keeps
 * the RCSL registry's names, and the two can differ in case or punctuation; see `projectAliases`. Empty when Logs
 * cannot be asked, which leaves the scope as it was before aliases existed; a caller for whom that would show an empty
 * answer as no use passes `strict` and gets `LogsAliasesUnavailable` instead, also while a failure is still remembered.
 */
async function scopeAliases(projectRows: ScopeProject[], token: string, email: string, strict = false): Promise<ScopeAliases> {
  if (!aliasSources || aliasSources.until <= Date.now()) {
    const loading = (aliasLoading ??= loadAliasSources(token, email).finally(() => {
      aliasLoading = null;
    }));
    aliasSources = await loading;
  }
  if (strict && aliasSources.failed) throw new LogsAliasesUnavailable();
  return projectAliases({ projects: projectRows, agentProject: aliasSources.agentProject, logsAgents: aliasSources.logsAgents });
}

async function projectRows(): Promise<ScopeProject[]> {
  return db
    .select({ id: projects.id, name: projects.name, organizationId: organizations.id, organizationName: organizations.name })
    .from(projects)
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .orderBy(asc(organizations.name), asc(projects.name));
}

function scopeHeaders(token: string, email: string, caller: ReturnType<typeof logsCaller>): Headers {
  const headers = new Headers({ "x-studio-token": token, "x-studio-user": email });
  if (caller.kind === "admin") {
    headers.set("x-studio-admin", "1");
  } else {
    const scope = encodeScope(caller.pairs);
    if (scope.length > maxScopeHeaderLength) throw new LogsScopeTooLarge();
    headers.set("x-studio-scope", scope);
  }
  return headers;
}

/** The headers that tell Logs who is asking and which projects they may read. */
export async function logsHeaders(user: CurrentUser, filter: ScopeFilterInput, path: string): Promise<Headers> {
  const token = env.logsServiceToken;
  if (!token) throw new Error("LOGS_SERVICE_TOKEN is not set");
  const rows = await projectRows();
  const unrestricted = readsEverything({ isAdmin: user.isAdmin, filter, path });
  const caller = logsCaller({
    isAdmin: user.isAdmin,
    projects: rows,
    readable: user.isAdmin ? null : new Set(user.projectRoles.keys()),
    filter,
    path,
    // A member who reads no project has nothing to add a spelling to.
    aliases: unrestricted || user.projectRoles.size === 0 ? undefined : await scopeAliases(rows, token, user.email),
  });
  return scopeHeaders(token, user.email, caller);
}

/**
 * The headers for reading what a class did with its agents: the scope is exactly the projects of those agents, for
 * everyone, an administrator included, and whatever role the teacher holds in them now, since a class's results do not
 * depend on it (the role is checked when an agent is given, not after). Unlike the other views, it does not go on without
 * the spellings Logs holds: an agent filed under another spelling would count as outside the scope and the class would
 * show no use, so it throws `LogsAliasesUnavailable` when they cannot be read, even if older lists are at hand, which
 * may lack an agent added since.
 */
export async function logsHeadersForProjects(email: string, projectIds: ReadonlySet<string>): Promise<Headers> {
  const token = env.logsServiceToken;
  if (!token) throw new Error("LOGS_SERVICE_TOKEN is not set");
  const rows = await projectRows();
  const caller = logsCaller({
    isAdmin: false,
    projects: rows,
    readable: projectIds,
    filter: {},
    path: "v1/accounts/usage",
    aliases: projectIds.size === 0 ? undefined : await scopeAliases(rows, token, email, true),
  });
  return scopeHeaders(token, email, caller);
}

const usageTimeoutMs = 3000;
const usageCache = new TtlCache<AgentUsage | null>(500);
const usageHitMs = 30_000;
// A failure is remembered briefly so that a stalled Logs is not asked, and waited for, on every render.
const usageMissMs = 10_000;

/**
 * Turns of one agent over the last week, summarized, or null when Logs is not configured, slow
 * or answers badly: the editor must open whether or not Logs does. The caller's own project
 * scope applies. A non-administrator is narrowed to the agent's project, which keeps the scope
 * header small; an administrator is not, since turns whose agent no captured list names carry no
 * project and show only without a filter.
 */
export async function fetchAgentUsage(user: CurrentUser, agent: { id: string; projectId: string }): Promise<AgentUsage | null> {
  if (!logsConfigured()) return null;
  const cacheKey = `${user.isAdmin ? "admin" : user.email}::${agent.id}`;
  const cached = usageCache.get(cacheKey);
  if (cached) return cached.value;
  const result = await requestAgentUsage(user, agent);
  usageCache.set(cacheKey, result, result ? usageHitMs : usageMissMs);
  return result;
}

async function requestAgentUsage(user: CurrentUser, agent: { id: string; projectId: string }): Promise<AgentUsage | null> {
  try {
    const headers = await logsHeaders(user, user.isAdmin ? {} : { project: agent.projectId }, "v1/turns");
    headers.set("accept-encoding", "identity");
    const since = new Date(Date.now() - usageWindowDays * 24 * 3600 * 1000).toISOString();
    const query = new URLSearchParams({ prompt: agent.id, since, limit: String(usagePageSize), preview: "1" });
    const response = await fetch(`${env.logsApi}/v1/turns?${query}`, {
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(usageTimeoutMs),
    });
    if (!response.ok) {
      logEvent("logs_usage_failed", { reason: "http", status: response.status });
      return null;
    }
    const turns = parseUsageTurns(await response.json());
    if (!turns) {
      logEvent("logs_usage_failed", { reason: "unexpected_body" });
      return null;
    }
    return summarizeUsage(turns);
  } catch (error) {
    logEvent("logs_usage_failed", {
      reason: error instanceof LogsScopeTooLarge ? "scope_too_large" : error instanceof Error ? error.name : typeof error,
    });
    return null;
  }
}
