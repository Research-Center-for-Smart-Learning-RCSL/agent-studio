/** Pure scope rules for the Logs integration; see docs/logs-integration.md. */

export type ScopeProject = { id: string; name: string; organizationId: string; organizationName: string };
export type ScopeFilterInput = { organization?: string; project?: string };

export type LogsCaller =
  | { kind: "admin" }
  | { kind: "scoped"; pairs: [string, string][] };

/** One agent as the Logs agent list names it: Logs records the organization and project spelling it captured. */
export type LogsAgentRef = { promptId: string; org: string; project: string };

/** Other spellings Logs holds for a Studio project, by Studio project id. */
export type ScopeAliases = ReadonlyMap<string, readonly [string, string][]>;

const pairKey = (organization: string, project: string) => `${organization}\u0000${project}`;

/** A name reduced to its letters and digits, case folded: the rule the RCSL backend uses to match project titles. */
export function nameKey(text: string): string {
  return [...text.toLowerCase()].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).join("");
}

/**
 * The spellings under which Logs holds a Studio project's agents when they differ from Studio's name, for example
 * "AI-based Research" in Logs for "AI_Based Research" in Studio. Logs matches a scope by exact names, so without these
 * a project's history is unreachable once the project is selected.
 *
 * A spelling counts only when all of these hold: Logs names it for an agent that Studio keeps in this project; it is
 * not the exact organization and name of any Studio project; it differs from this project's organization and name only
 * in case and punctuation; no other Studio project has the same organization and name under that rule; and Logs files
 * no agent of another Studio project under it. An alias grants a whole Logs project, so these checks keep it from
 * reaching another Studio project's turns. Agents that Studio does not know at all cannot be told apart and still share
 * the spelling.
 */
export function projectAliases(input: {
  projects: readonly ScopeProject[];
  /** Studio's agent id to the id of the project that holds it. */
  agentProject: ReadonlyMap<string, string>;
  logsAgents: readonly LogsAgentRef[];
}): Map<string, [string, string][]> {
  const byId = new Map(input.projects.map((project) => [project.id, project]));
  const exact = new Set(input.projects.map((project) => pairKey(project.organizationName, project.name)));
  const keyOf = (orgName: string, name: string) => `${nameKey(orgName)}\u0000${nameKey(name)}`;
  const sameKeyCount = new Map<string, number>();
  for (const project of input.projects) {
    const key = keyOf(project.organizationName, project.name);
    sameKeyCount.set(key, (sameKeyCount.get(key) ?? 0) + 1);
  }
  const ownersOfSpelling = new Map<string, Set<string>>();
  for (const ref of input.logsAgents) {
    const ownerId = input.agentProject.get(ref.promptId);
    if (!ownerId) continue;
    const key = pairKey(ref.org, ref.project);
    ownersOfSpelling.set(key, (ownersOfSpelling.get(key) ?? new Set<string>()).add(ownerId));
  }
  const found = new Map<string, Map<string, [string, string]>>();
  for (const ref of input.logsAgents) {
    const owner = byId.get(input.agentProject.get(ref.promptId) ?? "");
    if (!owner || exact.has(pairKey(ref.org, ref.project))) continue;
    const projectKey = nameKey(owner.name);
    const orgKey = nameKey(owner.organizationName);
    if (!projectKey || !orgKey || nameKey(ref.project) !== projectKey || nameKey(ref.org) !== orgKey) continue;
    if (sameKeyCount.get(keyOf(owner.organizationName, owner.name)) !== 1) continue;
    const owners = ownersOfSpelling.get(pairKey(ref.org, ref.project));
    if (owners && [...owners].some((id) => id !== owner.id)) continue;
    const spellings = found.get(owner.id) ?? new Map<string, [string, string]>();
    spellings.set(pairKey(ref.org, ref.project), [ref.org, ref.project]);
    found.set(owner.id, spellings);
  }
  return new Map([...found].map(([id, spellings]) => [id, [...spellings.values()]]));
}

/** The agents of Logs' agent list, or null when the body is not that list. */
export function parseLogsAgents(body: unknown): LogsAgentRef[] | null {
  if (!Array.isArray(body)) return null;
  const refs: LogsAgentRef[] = [];
  for (const item of body) {
    if (typeof item !== "object" || item === null) return null;
    const { prompt_id: promptId, org, project } = item as Record<string, unknown>;
    if (typeof promptId !== "string" || typeof org !== "string" || typeof project !== "string") continue;
    refs.push({ promptId, org, project });
  }
  return refs;
}

/** Whether a caller reads every project with no scope: an administrator with no filter, or on a view that adds up all projects. */
export function readsEverything(input: { isAdmin: boolean; filter: ScopeFilterInput; path: string }): boolean {
  const filtered = Boolean(input.filter.organization || input.filter.project);
  return input.isAdmin && (!filtered || needsAdmin(input.path));
}

/** Paths whose answer adds up every project; only a Studio administrator may read them, and the project filter does not narrow them. */
const unrestrictedPrefixes = ["v1/analytics", "v1/admin"];

export function needsAdmin(path: string): boolean {
  return unrestrictedPrefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * The projects Logs may show this user. Administrators with no filter selected
 * read everything; otherwise the caller is limited to the readable projects,
 * narrowed by the header filter. A filter naming a project the user cannot read
 * narrows to nothing, never widens.
 */
export function logsCaller(input: {
  isAdmin: boolean;
  projects: ScopeProject[];
  readable: ReadonlySet<string> | null;
  filter: ScopeFilterInput;
  path: string;
  /** Other spellings Logs holds for a project; added to the pairs of every project that is let through. */
  aliases?: ScopeAliases;
}): LogsCaller {
  const { isAdmin, projects, readable, filter, path, aliases } = input;
  if (readsEverything({ isAdmin, filter, path })) return { kind: "admin" };
  const pairs = new Map<string, [string, string]>();
  for (const project of projects) {
    if (readable && !readable.has(project.id)) continue;
    if (filter.organization && project.organizationId !== filter.organization) continue;
    if (filter.project && project.id !== filter.project) continue;
    pairs.set(pairKey(project.organizationName, project.name), [project.organizationName, project.name]);
    for (const alias of aliases?.get(project.id) ?? []) pairs.set(pairKey(alias[0], alias[1]), [alias[0], alias[1]]);
  }
  return { kind: "scoped", pairs: [...pairs.values()] };
}

/** The scope header value: base64url of a JSON list of [organization, project] pairs. */
export function encodeScope(pairs: [string, string][]): string {
  return Buffer.from(JSON.stringify(pairs), "utf8").toString("base64url");
}

/** Headers beyond this size risk being refused by the proxy in front of Logs. */
export const maxScopeHeaderLength = 6000;

/**
 * The upstream path for a client-supplied one, or null when it may not be
 * forwarded: only the versioned API, never sign-in, health or the feedback board. The segments
 * arrive decoded, so each is encoded again on the way out; a segment such as
 * "%2e%2e" then reaches Logs as literal text instead of a dot segment.
 */
export function forwardablePath(segments: string[]): string | null {
  const unsafe = (s: string) => s === "" || s === "." || s === ".." || [...s].some((c) => c === "/" || c === String.fromCharCode(92) || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);
  if (segments.length === 0 || segments.some(unsafe)) return null;
  if (segments[0] !== "v1" || segments.length < 2) return null;
  // The feedback board has no page in Studio, so it is not reachable through the proxy either.
  if (segments[1] === "health" || segments[1] === "auth" || segments[1] === "feedback") return null;
  return segments.map(encodeURIComponent).join("/");
}
