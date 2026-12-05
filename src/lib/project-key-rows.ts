// Pure parts of project key management (docs/api-key-management.md): how a key is identified without being shown,
// how Studio's keys compare with the RCSL registry, and what an import from the registry would do.
import { createHash } from "node:crypto";
import { isProjectKey, nameKey, type RegistryProject } from "./rcsl-registry";

/** The first characters of a fingerprint that identify a key in the interface and the audit log, as the backend logs `key_fp`. */
export const FINGERPRINT_PREFIX = 8;

export const fingerprintOf = (key: string) => createHash("sha256").update(key).digest("hex");

export const lastFourOf = (key: string) => key.slice(-4);

export type RegistryStatus = "same" | "different" | "missing";

// What the admin page reads from /api/admin/project-keys and from the import. Kept here, not in project-keys.ts,
// so the browser can import the types without touching the server-only module.
export type KeyView = { id: number; lastFour: string; fingerprint: string; createdBy: string; createdAt: string; verifiedAt: string | null; registry: RegistryStatus | null };
export type ProjectKeysView = { projectId: string; name: string; organizationId: string; organizationName: string; keys: KeyView[]; registryKeys: number | null };
export type ProjectKeyOverview = { projects: ProjectKeysView[]; registryAvailable: boolean };
export type ImportReason = "not_project_key" | "unknown_project" | "ambiguous_project" | "refused" | "mismatch";
export type ImportReport = { imported: number; present: number; problems: { organization: string; project: string; reason: ImportReason }[] };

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

export const registryStatus = (fingerprint: string, registered: ReadonlySet<string> | null): RegistryStatus =>
  !registered ? "missing" : registered.has(fingerprint) ? "same" : "different";

export type ImportOutcome = "not_project_key" | "present" | "unknown_project" | "ambiguous_project" | "to_verify";

export type ImportItem = { organization: string; project: string; apiKey: string; outcome: ImportOutcome; projectId?: string };

/**
 * What importing the registry's keys would do with each of them, before OpenAI is asked anything. A key that is not
 * a project key cannot be tied to a project by OpenAI, and a key whose project Studio does not hold (or holds twice
 * under look-alike names) is reported instead of guessed.
 */
export function planImport(
  registry: RegistryProject[],
  storedFingerprints: ReadonlySet<string>,
  studioProjects: { id: string; name: string; organizationName: string }[],
): ImportItem[] {
  const byNames = new Map<string, Set<string>>();
  for (const project of studioProjects) {
    const organizationKey = nameKey(project.organizationName);
    const projectKey = nameKey(project.name);
    if (!organizationKey || !projectKey) continue;
    const id = `${organizationKey}\n${projectKey}`;
    byNames.set(id, (byNames.get(id) ?? new Set()).add(project.id));
  }
  return registry.map((entry) => {
    const item = { organization: entry.organization, project: entry.project, apiKey: entry.apiKey };
    if (!isProjectKey(entry.apiKey)) return { ...item, outcome: "not_project_key" as const };
    if (storedFingerprints.has(fingerprintOf(entry.apiKey))) return { ...item, outcome: "present" as const };
    const ids = byNames.get(`${nameKey(entry.organization)}\n${nameKey(entry.project)}`);
    if (!ids) return { ...item, outcome: "unknown_project" as const };
    if (ids.size > 1) return { ...item, outcome: "ambiguous_project" as const };
    return { ...item, outcome: "to_verify" as const, projectId: [...ids][0] };
  });
}
