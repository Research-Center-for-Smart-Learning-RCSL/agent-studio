// Registry keys that never went through Studio (docs/api-key-management.md, drift detection). The devices are still
// served such a key as the registry lists it, so it is the one thing that reaches them without Studio knowing of it.
// Pure: no database, no environment, no network.
import { FINGERPRINT_PREFIX, lastFourOf } from "./project-key-rows";
import { isProjectKey } from "./rcsl-registry";
import type { ServedEntry } from "./registry-overlay";

/** What OpenAI said the last time an import asked about a key that Studio then did not store. */
export type Check = "refused" | "unknown_project";

/**
 * not_project_key: OpenAI cannot tie it to a project, so Studio cannot store it until a project key replaces it.
 * refused: the last import got no confirmation from OpenAI, usually because the key was deleted or disabled.
 * unknown_project: OpenAI confirmed it, for a project Studio does not hold yet, which an organization id brings in.
 * unchecked: a project key no import has asked OpenAI about, so nothing is known of it. A page never asks, because
 * that would send every key to OpenAI each time an administrator opened it.
 */
export type DriftKind = "not_project_key" | "refused" | "unknown_project" | "unchecked";

/** A registry key the devices get that Studio holds no copy of, before what is known of it is added. */
export type Passed = { fingerprint: string; lastFour: string; organization: string; project: string; projectKey: boolean };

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
export function passedOf(served: ServedEntry[]): Passed[] {
  const seen = new Set<string>();
  const found: Passed[] = [];
  for (const entry of served) {
    if (entry.kind !== "passed" || seen.has(entry.fingerprint)) continue;
    seen.add(entry.fingerprint);
    found.push({ fingerprint: entry.fingerprint, lastFour: lastFourOf(entry.apiKey), organization: entry.organization, project: entry.project, projectKey: isProjectKey(entry.apiKey) });
  }
  return found.sort((a, b) => a.organization.localeCompare(b.organization) || a.project.localeCompare(b.project) || (a.fingerprint < b.fingerprint ? -1 : 1));
}

/** What is known of a key: its shape first, then what OpenAI last said, and nothing before an import has asked. */
export const kindOf = (item: Pick<Passed, "projectKey">, check: Check | null): DriftKind => (!item.projectKey ? "not_project_key" : (check ?? "unchecked"));
