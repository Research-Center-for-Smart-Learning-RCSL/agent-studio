// Registry keys that never went through Studio (docs/api-key-management.md, drift detection). The devices are still
// served such a key as the registry lists it, so it is the one thing that reaches them without Studio knowing of it.
// Pure: no database, no environment, no network.
import { FINGERPRINT_PREFIX, lastFourOf } from "./project-key-rows";
import { isProjectKey, nameKey } from "./rcsl-registry";
import type { ServedEntry } from "./registry-overlay";

/**
 * not_project_key: OpenAI cannot tie it to a project, so Studio cannot store it until a project key replaces it.
 * needs_organization: no active Studio organization carries the team's name, so an organization id is needed first.
 * importable: Studio has the team, and the import files the key under the project OpenAI names for it.
 */
export type DriftKind = "not_project_key" | "needs_organization" | "importable";

export type Found = { fingerprint: string; lastFour: string; organization: string; project: string; kind: DriftKind };

/** What the admin page is told of a key: enough to find it again and to say which one it is, never the key. */
export type DriftItem = {
  id: string;
  fingerprint: string;
  lastFour: string;
  organization: string;
  project: string;
  kind: DriftKind;
  firstSeenAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
};

export type RegistryDrift = { pending: DriftItem[]; known: DriftItem[] };

/** How an item is named to the page and by the page, which a fingerprint of 16 characters tells apart as well as a full one. */
export const driftId = (fingerprint: string) => fingerprint.slice(0, 16);

/** The shown start of a fingerprint, as the keys table shows it. */
export const shownFingerprint = (fingerprint: string) => fingerprint.slice(0, FINGERPRINT_PREFIX);

/**
 * The registry keys the devices get that Studio holds no copy of and has not revoked, one per key however many labels
 * list it. This is what the overlay passes through, so what is reported is what the devices are served.
 */
export function driftOf(served: ServedEntry[], activeOrganizationNames: string[]): Found[] {
  const known = new Set(activeOrganizationNames.map(nameKey).filter(Boolean));
  const seen = new Set<string>();
  const found: Found[] = [];
  for (const entry of served) {
    if (entry.kind !== "passed" || seen.has(entry.fingerprint)) continue;
    seen.add(entry.fingerprint);
    found.push({
      fingerprint: entry.fingerprint,
      lastFour: lastFourOf(entry.apiKey),
      organization: entry.organization,
      project: entry.project,
      kind: !isProjectKey(entry.apiKey) ? "not_project_key" : known.has(nameKey(entry.organization)) ? "importable" : "needs_organization",
    });
  }
  return found.sort((a, b) => a.organization.localeCompare(b.organization) || a.project.localeCompare(b.project) || (a.fingerprint < b.fingerprint ? -1 : 1));
}
