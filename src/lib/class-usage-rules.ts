import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";
import type { StudentCounts } from "./class-report";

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

const emptyKinds = (): Record<ClassInputKind, number> => Object.fromEntries(CLASS_INPUT_KINDS.map((kind) => [kind, 0])) as Record<ClassInputKind, number>;

/**
 * Adds up, for each student, what Logs counted for the agents that student may use: the class's own and the ones given
 * to that student alone, as in the student's own list. Figures for any other agent are left out, so one student's
 * individual agent never counts towards another. `conversations` adds the per-agent counts, so a conversation that changed
 * agent midway counts under each of them.
 */
export function addUp(
  students: readonly { rosterId: string; studentNo: string; name: string; boundEmail: string | null; boundSub: string | null }[],
  classAgentIds: ReadonlySet<string>,
  ownAgentIds: ReadonlyMap<string, ReadonlySet<string>>,
  items: readonly UsageItem[],
): StudentCounts[] {
  return students.map((student) => {
    const state = student.boundEmail === null ? "unbound" : student.boundSub === null ? "noAccount" : "ready";
    const counts: StudentCounts = { rosterId: student.rosterId, studentNo: student.studentNo, name: student.name, state, byKind: emptyKinds(), conversations: 0, lastUsed: null };
    if (state !== "ready") return counts;
    const own = ownAgentIds.get(student.rosterId);
    for (const item of items) {
      if (item.account !== student.boundSub || !(classAgentIds.has(item.agent) || own?.has(item.agent))) continue;
      for (const kind of CLASS_INPUT_KINDS) counts.byKind[kind] += item.turns[kind] ?? 0;
      counts.conversations += item.conversations;
      const day = item.lastUsed?.slice(0, 10) ?? null;
      if (day !== null && (counts.lastUsed === null || day > counts.lastUsed)) counts.lastUsed = day;
    }
    return counts;
  });
}
