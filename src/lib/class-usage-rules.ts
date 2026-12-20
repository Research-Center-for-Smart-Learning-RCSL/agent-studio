import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";
import type { Figures, StudentCounts } from "./class-report";

/** What Logs says about one account and one agent. */
export type UsageItem = { account: string; agent: string; turns: Record<string, number>; conversations: number; lastUsed: string | null };

/** A Taipei timestamp as Logs writes it; its first ten characters are the Taipei day. */
const TAIPEI_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?\+08:00$/;

/** The items of Logs' answer, or null when the body is not that answer: a figure that is not a count is never shown as one. */
export function parseUsage(body: unknown): UsageItem[] | null {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { items?: unknown }).items)) return null;
  const items: UsageItem[] = [];
  for (const raw of (body as { items: unknown[] }).items) {
    if (typeof raw !== "object" || raw === null) return null;
    const { account, agent, turns, conversations, last_used: lastUsed } = raw as Record<string, unknown>;
    if (typeof account !== "string" || typeof agent !== "string" || typeof turns !== "object" || turns === null) return null;
    if (!Number.isInteger(conversations) || (conversations as number) < 0) return null;
    if (lastUsed !== null && (typeof lastUsed !== "string" || !TAIPEI_TIME.test(lastUsed))) return null;
    const counts: Record<string, number> = {};
    for (const [kind, n] of Object.entries(turns)) {
      if (!Number.isInteger(n) || (n as number) < 0) return null;
      counts[kind] = n as number;
    }
    items.push({ account, agent, turns: counts, conversations: conversations as number, lastUsed: lastUsed as string | null });
  }
  return items;
}

/** Logs takes at most this many accounts and this many agents in one request (USAGE_ACCOUNTS_MAX, USAGE_AGENTS_MAX). */
export const USAGE_CHUNK = 1000;
/** More requests than this for one page view is a class too large to read this way. */
export const USAGE_MAX_REQUESTS = 16;

/**
 * The requests that together ask Logs about every account and every agent: each pair of an accounts chunk and an
 * agents chunk, so that an account and an agent meet in exactly one request and no figure is added twice. Null when
 * that would take more than USAGE_MAX_REQUESTS.
 */
export function usageRequests(accounts: readonly string[], agents: readonly string[]): { accounts: string[]; agents: string[] }[] | null {
  const chunks = (items: readonly string[]) => Array.from({ length: Math.ceil(items.length / USAGE_CHUNK) }, (_, i) => items.slice(i * USAGE_CHUNK, (i + 1) * USAGE_CHUNK));
  const accountChunks = chunks(accounts);
  const agentChunks = chunks(agents);
  if (accountChunks.length * agentChunks.length > USAGE_MAX_REQUESTS) return null;
  return accountChunks.flatMap((a) => agentChunks.map((g) => ({ accounts: a, agents: g })));
}

/**
 * Whether a status Logs answered with says the request itself is wrong, which asking again will not change: a bad
 * body, an unknown kind, a refused token. Slowness (408, 429) and Logs failing (5xx) are worth trying again.
 */
export const isPermanentRefusal = (status: number) => status >= 400 && status < 500 && status !== 408 && status !== 429;

const emptyFigures = (): Figures => ({ byKind: Object.fromEntries(CLASS_INPUT_KINDS.map((kind) => [kind, 0])) as Record<ClassInputKind, number>, conversations: 0, lastUsed: null });

function add(into: Figures, item: UsageItem) {
  for (const kind of CLASS_INPUT_KINDS) into.byKind[kind] += item.turns[kind] ?? 0;
  into.conversations += item.conversations;
  const day = item.lastUsed?.slice(0, 10) ?? null;
  if (day !== null && (into.lastUsed === null || day > into.lastUsed)) into.lastUsed = day;
}

/**
 * Adds up, for each student, what Logs counted for the agents that student may use: the class's own and the ones given
 * to that student alone, as in the student's own list, both in total and for each of those agents. An agent the student
 * has twice, from the class and as their own, is one agent. Figures for any other agent are left out, so one student's
 * individual agent never counts towards another. `conversations` adds the per-agent counts, so a conversation that
 * changed agent midway counts under each of them.
 */
export function addUp(
  students: readonly { rosterId: string; studentNo: string; name: string; boundEmail: string | null; boundSub: string | null }[],
  classAgentIds: ReadonlySet<string>,
  ownAgentIds: ReadonlyMap<string, ReadonlySet<string>>,
  items: readonly UsageItem[],
): StudentCounts[] {
  const byAccount = new Map<string, UsageItem[]>();
  for (const item of items) {
    const accountItems = byAccount.get(item.account);
    if (accountItems) accountItems.push(item);
    else byAccount.set(item.account, [item]);
  }

  return students.map((student) => {
    const own = ownAgentIds.get(student.rosterId);
    const state = student.boundEmail === null ? "unbound"
      : student.boundSub === null ? "noAccount"
      : classAgentIds.size === 0 && !own?.size ? "noAgents"
      : "ready";
    const counts: StudentCounts = { rosterId: student.rosterId, studentNo: student.studentNo, name: student.name, state, ...emptyFigures(), byAgent: {} };
    if (state !== "ready" || student.boundSub === null) return counts;
    // Defined, not assigned: an id is never "__proto__" today, but a key that is one must not reach the prototype.
    counts.byAgent = Object.fromEntries([...new Set([...classAgentIds, ...(own ?? [])])].map((agent) => [agent, emptyFigures()]));
    for (const item of byAccount.get(student.boundSub) ?? []) {
      const ofAgent = Object.hasOwn(counts.byAgent, item.agent) ? counts.byAgent[item.agent] : undefined;
      if (!ofAgent) continue;
      add(counts, item);
      add(ofAgent, item);
    }
    return counts;
  });
}
