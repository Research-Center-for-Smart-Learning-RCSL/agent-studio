// The RCSL registry (GET {RCSL_API}/openai) lists organizations and projects by name, each project with its
// OpenAI key. It carries no OpenAI identifiers, so a project's proj_ id is read back from OpenAI with its own key.
// Kept free of env and database access so it can be exercised against the real registry.

export type RegistryProject = { organization: string; project: string; apiKey: string };

export type Candidate = { organization: string; project: string; suggestedOrganizationId: string | null };

/** Names compare equal across case, spacing, punctuation and full-width forms ("114 學習科學A" and "114學習科學A"). */
export const nameKey = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Only a project-scoped key names its own project in `openai-project`; a user-level key names the user's
 * default project instead, which would store the wrong identifier.
 */
export const isProjectKey = (key: string) => /^sk-(?:proj|svcacct)-/.test(key);

/** The registry stores each key with one extra character inserted before its last five; this takes it out. */
export function keyFromRegistry(stored: unknown): string | null {
  return typeof stored === "string" && stored.startsWith("sk-") && stored.length > 8 ? stored.slice(0, -6) + stored.slice(-5) : null;
}

/** One malformed organization or project must not hide the rest, so anything unreadable is skipped. */
export function parseRegistry(payload: unknown): RegistryProject[] {
  const organizations = (payload as { data?: { organization?: unknown } } | null)?.data?.organization;
  if (!Array.isArray(organizations)) return [];
  const found: RegistryProject[] = [];
  for (const org of organizations as { name?: unknown; project?: unknown }[]) {
    for (const project of Array.isArray(org?.project) ? (org.project as { name?: unknown; api_key?: unknown }[]) : []) {
      const apiKey = keyFromRegistry(project?.api_key);
      if (apiKey) found.push({ organization: typeof org.name === "string" ? org.name : "", project: typeof project.name === "string" ? project.name : "", apiKey });
    }
  }
  return found;
}

export async function fetchRegistry(base: string, authorization: string, fetchImpl: typeof fetch = fetch): Promise<RegistryProject[]> {
  const response = await fetchImpl(`${base}/openai`, { headers: { Authorization: authorization }, cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error(`RCSL registry returned ${response.status}`);
  return parseRegistry(await response.json());
}

/** OpenAI names the project a key belongs to in the `openai-project` header of any request it accepts. */
export async function projectIdOfKey(key: string, fetchImpl: typeof fetch = fetch, organizationId?: string): Promise<string | null> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  // OpenAI refuses a key sent with the identifier of an organization it does not belong to, which is how one is checked.
  if (organizationId) headers["OpenAI-Organization"] = organizationId;
  for (const path of ["files", "models"]) {
    try {
      const response = await fetchImpl(`https://api.openai.com/v1/${path}?limit=1`, { headers, signal: AbortSignal.timeout(12_000) });
      await response.body?.cancel();
      const scope = response.headers.get("openai-project");
      if (response.ok && scope?.startsWith("proj_")) return scope;
    } catch {
      // Try the next endpoint; a key without access to one may still reach the other. Never log this error:
      // the TypeError for a malformed Authorization header quotes the key.
    }
  }
  return null;
}

export function keysOfProject(registry: RegistryProject[], organization: string, project: string): string[] {
  return [...new Set(registry.filter((entry) => entry.organization === organization && entry.project === project).map((entry) => entry.apiKey))];
}

/**
 * Registry projects the administrator can still add. Names in the registry are the lab's own labels (and the
 * ones agent.rcsl.online and Logs match by), so they need not equal the names Studio holds; this only hides the
 * ones that obviously match an active project, and adding resolves the real identifier and reports a project
 * Studio already has. An organization whose name is shared by two Studio organizations gets no suggestion.
 */
export function candidates(
  registry: RegistryProject[],
  organizations: { id: string; name: string }[],
  projects: { organizationId: string; name: string; active: boolean }[],
): Candidate[] {
  const organizationByName = new Map<string, string | null>();
  for (const { id, name } of organizations) {
    const key = nameKey(name);
    if (key) organizationByName.set(key, organizationByName.has(key) ? null : id);
  }
  const present = new Set(projects.filter((p) => p.active).map((p) => `${p.organizationId}
${nameKey(p.name)}`));
  const seen = new Set<string>();
  const found: Candidate[] = [];
  for (const { organization, project } of registry) {
    if (!organization || !project) continue;
    const suggestedOrganizationId = organizationByName.get(nameKey(organization)) ?? null;
    if (suggestedOrganizationId && nameKey(project) && present.has(`${suggestedOrganizationId}
${nameKey(project)}`)) continue;
    const id = `${organization}
${project}`;
    if (seen.has(id)) continue;
    seen.add(id);
    found.push({ organization, project, suggestedOrganizationId });
  }
  return found.sort((a, b) => a.organization.localeCompare(b.organization) || a.project.localeCompare(b.project));
}

/** Registry organizations no Studio organization carries the name of, which an administrator may add. */
export function missingOrganizations(registry: RegistryProject[], organizations: { name: string }[]): string[] {
  const known = new Set(organizations.map((o) => nameKey(o.name)));
  const names = new Set(registry.map((entry) => entry.organization).filter((name) => name && !known.has(nameKey(name))));
  return [...names].sort((a, b) => a.localeCompare(b));
}
