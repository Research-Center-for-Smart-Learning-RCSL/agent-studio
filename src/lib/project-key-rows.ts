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
export type ImportReason = "not_project_key" | "unknown_project" | "refused";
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

export const allRegistryFingerprints = (registry: RegistryProject[]): Set<string> => new Set(registry.map((entry) => fingerprintOf(entry.apiKey)));

/**
 * How a stored key stands against the registry. The registry is searched for the key itself, under any names,
 * because Studio and the registry do not always call a project the same thing; `registeredForProject` only tells a
 * project the registry lists with other keys from one it does not list at all.
 */
export const registryStatus = (fingerprint: string, registeredAnywhere: ReadonlySet<string>, registeredForProject: ReadonlySet<string> | null): RegistryStatus =>
  registeredAnywhere.has(fingerprint) ? "same" : registeredForProject ? "different" : "missing";

export type ImportOutcome = "not_project_key" | "present" | "to_verify";

export type ImportItem = { organization: string; project: string; apiKey: string; outcome: ImportOutcome };

/**
 * What importing the registry's keys would do with each of them, before OpenAI is asked anything. A key that is not
 * a project key cannot be tied to a project by OpenAI, and a key Studio already holds needs nothing. Every other key
 * goes to OpenAI, whose answer, not the registry's names, decides which Studio project it belongs to.
 */
export function planImport(registry: RegistryProject[], storedFingerprints: ReadonlySet<string>): ImportItem[] {
  return registry.map((entry) => {
    const item = { organization: entry.organization, project: entry.project, apiKey: entry.apiKey };
    if (!isProjectKey(entry.apiKey)) return { ...item, outcome: "not_project_key" as const };
    if (storedFingerprints.has(fingerprintOf(entry.apiKey))) return { ...item, outcome: "present" as const };
    return { ...item, outcome: "to_verify" as const };
  });
}
