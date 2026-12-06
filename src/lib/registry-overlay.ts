// The registry as the Tablet and the Robot are served it when Studio answers for GET /openai
// (docs/api-key-management.md, Phase 2). The registry stays the source of the names and of every key Studio does not
// hold yet, and Studio decides which of its own keys are served. Pure: no database, no environment, no network.
import { fingerprintOf } from "./project-key-rows";
import type { RegistryProject } from "./rcsl-registry";

/** An unrevoked key Studio holds, with the names of its project and organization. */
export type StudioKey = {
  id: number;
  fingerprint: string;
  apiKey: string;
  projectId: string;
  projectName: string;
  organizationName: string;
  /** False when the project or its organization is inactive, which keeps the key from being served. */
  active: boolean;
};

/**
 * passed: a registry key Studio does not hold, served as the registry lists it.
 * same: a registry entry served with its own key, which Studio holds.
 * newer: a registry entry served with a newer key of the same project.
 * studio_only: a project whose names the registry does not list at all, served under Studio's names.
 */
export type ServedKind = "passed" | "same" | "newer" | "studio_only";

export type ServedEntry = { organization: string; project: string; apiKey: string; fingerprint: string; kind: ServedKind };

export type DroppedEntry = { organization: string; project: string; reason: "revoked" | "inactive" };

export type Composed = { served: ServedEntry[]; dropped: DroppedEntry[] };

const labelOf = (organization: string, project: string) => `${organization}\u0000${project}`;

/**
 * What the devices are served, in the registry's order so that nothing they rely on moves.
 *
 * - A registry entry whose key Studio holds keeps the names the registry lists it under, because the devices remember
 *   the organization and project they were set to by name and ask other services by name, and Studio's names differ
 *   from the registry's for some projects. It is served with the newest key of its project, so a key added in Studio
 *   reaches the devices without anyone touching the registry.
 * - A key revoked in Studio is not served, however long the registry still lists it, and neither is a key of an
 *   inactive project.
 * - A registry key Studio does not hold is passed through unchanged, so that teams that are not in Studio yet keep
 *   working until they are brought in.
 * - A project of Studio none of whose keys the registry lists is served under Studio's names.
 */
export function composeRegistry(studio: StudioKey[], registry: RegistryProject[], revoked: ReadonlySet<string>): Composed {
  const byFingerprint = new Map(studio.map((key) => [key.fingerprint, key]));
  const newestOfProject = new Map<string, StudioKey>();
  for (const key of studio) {
    const current = newestOfProject.get(key.projectId);
    if (!current || key.id > current.id) newestOfProject.set(key.projectId, key);
  }

  const served: ServedEntry[] = [];
  const dropped: DroppedEntry[] = [];
  const labelled = new Set<string>();
  const projectsListed = new Set<string>();
  for (const { organization, project, apiKey } of registry) {
    const fingerprint = fingerprintOf(apiKey);
    const held = byFingerprint.get(fingerprint);
    if (!held) {
      if (revoked.has(fingerprint)) dropped.push({ organization, project, reason: "revoked" });
      else served.push({ organization, project, apiKey, fingerprint, kind: "passed" });
      continue;
    }
    if (!held.active) {
      dropped.push({ organization, project, reason: "inactive" });
      continue;
    }
    projectsListed.add(held.projectId);
    const label = labelOf(organization, project);
    if (labelled.has(label)) continue;
    labelled.add(label);
    const newest = newestOfProject.get(held.projectId)!;
    served.push({ organization, project, apiKey: newest.apiKey, fingerprint: newest.fingerprint, kind: newest === held ? "same" : "newer" });
  }

  const unlisted = [...newestOfProject.values()]
    .filter((key) => key.active && !projectsListed.has(key.projectId) && !labelled.has(labelOf(key.organizationName, key.projectName)))
    .map((key): ServedEntry => ({ organization: key.organizationName, project: key.projectName, apiKey: key.apiKey, fingerprint: key.fingerprint, kind: "studio_only" }))
    .sort((a, b) => a.organization.localeCompare(b.organization) || a.project.localeCompare(b.project));
  return { served: [...served, ...unlisted], dropped };
}

/** The registry stores each key with one extra character inserted before its last five, which the apps remove. */
export const encodeForRegistry = (key: string) => key.slice(0, -5) + "X" + key.slice(-5);

/** The body of GET /openai: organizations in the order their first project is served, each with its projects. */
export function registryBody(entries: ServedEntry[]) {
  const organizations = new Map<string, { name: string; project: { api_key: string; name: string }[] }>();
  for (const entry of entries) {
    const organization = organizations.get(entry.organization) ?? { name: entry.organization, project: [] };
    organization.project.push({ api_key: encodeForRegistry(entry.apiKey), name: entry.project });
    organizations.set(entry.organization, organization);
  }
  return { organization: [...organizations.values()] };
}

/** What changes for the devices against what the registry serves today, by name and count only; never a key. */
export type RegistryPreview = {
  served: number;
  passed: number;
  same: number;
  /** Names served with a newer key of their project than the registry lists. */
  newer: string[];
  /** Names the registry does not list, served from Studio. */
  studioOnly: string[];
  /** Registry entries that are no longer served. */
  dropped: { name: string; reason: DroppedEntry["reason"] }[];
};

const nameOf = (entry: { organization: string; project: string }) => `${entry.organization} / ${entry.project}`;

export function previewOf({ served, dropped }: Composed): RegistryPreview {
  const named = (kind: ServedKind) => served.filter((entry) => entry.kind === kind).map(nameOf);
  return {
    served: served.length,
    passed: named("passed").length,
    same: named("same").length,
    newer: named("newer"),
    studioOnly: named("studio_only"),
    dropped: dropped.map((entry) => ({ name: nameOf(entry), reason: entry.reason })),
  };
}
