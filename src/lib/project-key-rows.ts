// Pure parts of project key management (docs/api-key-management.md): how a key is identified without being shown,
// how Studio's keys compare with the RCSL registry, and what an import from the registry would do.
import { createHash } from "node:crypto";
import { isProjectKey, nameKey, type RegistryProject } from "./rcsl-registry";

/** The first characters of a fingerprint that identify a key in the interface and the audit log, as the backend logs `key_fp`. */
export const FINGERPRINT_PREFIX = 8;

export const fingerprintOf = (key: string) => createHash("sha256").update(key).digest("hex");

export const lastFourOf = (key: string) => key.slice(-4);

export type RegistryStatus = "same" | "different" | "missing";

/**
 * Why a key the registry lists under a project's names is not one of that project's keys in Studio: it is not a project
 * key, which OpenAI cannot tie to a project, so Studio never stores it; it was revoked in Studio; Studio holds it under
 * another project, because the registry's names differ from the project OpenAI reports; or it is a project key Studio
 * has not stored, because OpenAI refused it or it reached the registry after the last import.
 */
export type RegistryGaps = { notProjectKey: number; revoked: number; elsewhere: number; notHeld: number };

// What the admin page reads from /api/admin/project-keys and from the import. Kept here, not in project-keys.ts,
// so the browser can import the types without touching the server-only module.
export type KeyView = { id: number; lastFour: string; fingerprint: string; createdBy: string; createdAt: string; verifiedAt: string | null; registry: RegistryStatus | null };
export type ProjectKeysView = { projectId: string; name: string; organizationId: string; organizationName: string; keys: KeyView[]; registryKeys: number | null; registryGaps: RegistryGaps | null };
export type ProjectKeyOverview = { projects: ProjectKeysView[]; registryAvailable: boolean };
export type ImportReason = "not_project_key" | "unknown_project" | "refused" | "organization_mismatch" | "conflict";
/** A registry team Studio does not hold yet: the project Studio would create for each of its keys, and the organization it may join. */
export type TeamProject = { projectId: string; name: string; keys: number };
export type TeamPlan = { registryOrganization: string; organizationId: string | null; projects: TeamProject[] };
export type ImportReport = {
  imported: number;
  present: number;
  /** Registry keys that were revoked in Studio, which an import does not bring back. */
  revoked: number;
  adopted: { organizations: number; projects: number };
  problems: { organization: string; project: string; reason: ImportReason }[];
  teams: TeamPlan[];
};

/**
 * Fingerprints of the registry's keys for the project that carries these names, or null when the registry has no
 * such project. Names are compared by `nameKey`, because Studio takes its names from the registry.
 */
export function registryFingerprints(registry: RegistryProject[], organization: string, project: string): Set<string> | null {
  const organizationKey = nameKey(organization);
  const projectKey = nameKey(project);
  if (!organizationKey || !projectKey) return null;
  const found = registry.filter((entry) => nameKey(entry.organization) === organizationKey && nameKey(entry.project) === projectKey);
  return found.length ? new Set(found.map((entry) => fingerprintOf(entry.apiKey))) : null;
}

/**
 * The registry's keys for the project that carries these names which Studio does not hold for that project, by reason.
 * `live` maps the fingerprint of every key Studio holds to its project; `revoked` holds the fingerprints it dropped.
 */
export function registryGaps(
  registry: RegistryProject[],
  organization: string,
  project: string,
  projectId: string,
  live: ReadonlyMap<string, string>,
  revoked: ReadonlySet<string>,
): RegistryGaps {
  const gaps: RegistryGaps = { notProjectKey: 0, revoked: 0, elsewhere: 0, notHeld: 0 };
  const organizationKey = nameKey(organization);
  const projectKey = nameKey(project);
  if (!organizationKey || !projectKey) return gaps;
  const counted = new Set<string>();
  for (const entry of registry) {
    if (nameKey(entry.organization) !== organizationKey || nameKey(entry.project) !== projectKey) continue;
    const fingerprint = fingerprintOf(entry.apiKey);
    if (counted.has(fingerprint)) continue;
    counted.add(fingerprint);
    const holder = live.get(fingerprint);
    if (holder === projectId) continue;
    if (holder !== undefined) gaps.elsewhere++;
    else if (revoked.has(fingerprint)) gaps.revoked++;
    else if (!isProjectKey(entry.apiKey)) gaps.notProjectKey++;
    else gaps.notHeld++;
  }
  return gaps;
}

export const allRegistryFingerprints = (registry: RegistryProject[]): Set<string> => new Set(registry.map((entry) => fingerprintOf(entry.apiKey)));

/**
 * How a stored key stands against the registry. The registry is searched for the key itself, under any names,
 * because Studio and the registry do not always call a project the same thing; `registeredForProject` only tells a
 * project the registry lists with other keys from one it does not list at all.
 */
export const registryStatus = (fingerprint: string, registeredAnywhere: ReadonlySet<string>, registeredForProject: ReadonlySet<string> | null): RegistryStatus =>
  registeredAnywhere.has(fingerprint) ? "same" : registeredForProject ? "different" : "missing";

export type ImportOutcome = "not_project_key" | "present" | "revoked" | "to_verify";

export type ImportItem = { organization: string; project: string; apiKey: string; outcome: ImportOutcome };

/**
 * What importing the registry's keys would do with each of them, before OpenAI is asked anything. A key that is not
 * a project key cannot be tied to a project by OpenAI, and a key Studio already holds needs nothing. A key revoked in
 * Studio stays out, or the next import would bring back what an administrator decided to drop while the registry
 * still lists it. Every other key goes to OpenAI, whose answer, not the registry's names, decides which Studio
 * project it belongs to.
 */
export function planImport(registry: RegistryProject[], storedFingerprints: ReadonlySet<string>, revokedFingerprints: ReadonlySet<string> = new Set()): ImportItem[] {
  return registry.map((entry) => {
    const item = { organization: entry.organization, project: entry.project, apiKey: entry.apiKey };
    if (!isProjectKey(entry.apiKey)) return { ...item, outcome: "not_project_key" as const };
    const fingerprint = fingerprintOf(entry.apiKey);
    if (storedFingerprints.has(fingerprint)) return { ...item, outcome: "present" as const };
    if (revokedFingerprints.has(fingerprint)) return { ...item, outcome: "revoked" as const };
    return { ...item, outcome: "to_verify" as const };
  });
}

/**
 * The name for a project made from keys the registry lists under several labels, which differ only in a trailing part
 * (a group number). OpenAI does not say what a project is called, so this is a proposal for an administrator to edit.
 */
export function proposeProjectName(labels: string[]): string {
  const unique = [...new Set(labels.map((label) => label.trim()).filter(Boolean))].sort();
  if (unique.length <= 1) return unique[0] ?? "";
  let prefix = unique[0];
  for (const label of unique.slice(1)) {
    let length = 0;
    while (length < prefix.length && prefix[length] === label[length]) length++;
    prefix = prefix.slice(0, length);
  }
  // Cut back to a whole word, so "… Agents Group 1" and "… Agents Group 2" become "… Agents Group" rather than "… Agents Group ".
  const boundary = prefix.search(/\s\S*$/u);
  const name = (boundary > 0 ? prefix.slice(0, boundary) : prefix).trim();
  return name.length >= 4 ? name : unique[0];
}

export type UnheldKey = { organization: string; project: string; projectId: string };

/**
 * Groups keys whose OpenAI project Studio does not hold by the registry's team label, then by project. A team joins the
 * Studio organization of the same name when there is exactly one; otherwise its organization id is left for the
 * administrator, because OpenAI does not reveal it from a key. Keys listed without a team name cannot start an organization.
 */
export function planTeams(keys: UnheldKey[], organizations: { id: string; name: string }[]): TeamPlan[] {
  const organizationByName = new Map<string, string | null>();
  for (const { id, name } of organizations) {
    const key = nameKey(name);
    if (key) organizationByName.set(key, organizationByName.has(key) ? null : id);
  }
  const teams = new Map<string, Map<string, { labels: string[]; keys: number }>>();
  for (const { organization, project, projectId } of keys) {
    if (!organization.trim()) continue;
    const projectsOfTeam = teams.get(organization) ?? new Map();
    const found = projectsOfTeam.get(projectId) ?? { labels: [], keys: 0 };
    found.labels.push(project);
    found.keys++;
    projectsOfTeam.set(projectId, found);
    teams.set(organization, projectsOfTeam);
  }
  return [...teams.entries()]
    .map(([registryOrganization, projectsOfTeam]) => ({
      registryOrganization,
      organizationId: organizationByName.get(nameKey(registryOrganization)) ?? null,
      projects: [...projectsOfTeam.entries()]
        .map(([projectId, { labels, keys }]) => ({ projectId, name: proposeProjectName(labels) || projectId, keys }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.projectId.localeCompare(b.projectId)),
    }))
    .sort((a, b) => a.registryOrganization.localeCompare(b.registryOrganization));
}
