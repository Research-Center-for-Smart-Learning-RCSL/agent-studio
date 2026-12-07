import "server-only";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, organizations, registryFindings } from "@/db/schema";
import { ForbiddenError } from "./authz";
import type { KeyActor } from "./project-keys";
import { driftId, driftOf, shownFingerprint, type DriftItem, type RegistryDrift } from "./registry-drift";
import { readRegistryOverlay } from "./runtime-registry";

type Current = DriftItem;

/**
 * The registry keys Studio holds no copy of, each with when a page first read it and whether an administrator has
 * acknowledged it. Reading records the keys not met before, which is why `firstSeenAt` is when Studio noticed and not
 * when the key was added to the registry. Throws when the registry cannot be read.
 */
async function currentDrift(fetchImpl: typeof fetch): Promise<Current[]> {
  const [{ served }, active] = await Promise.all([
    readRegistryOverlay(fetchImpl),
    db.select({ name: organizations.name }).from(organizations).where(eq(organizations.active, true)),
  ]);
  const found = driftOf(served, active.map((organization) => organization.name));
  if (!found.length) return [];
  await db.insert(registryFindings).values(found.map((item) => ({ fingerprint: item.fingerprint }))).onConflictDoNothing();
  const rows = await db.select().from(registryFindings).where(inArray(registryFindings.fingerprint, found.map((item) => item.fingerprint)));
  const byFingerprint = new Map(rows.map((row) => [row.fingerprint, row]));
  return found.map((item) => {
    const row = byFingerprint.get(item.fingerprint)!;
    return {
      id: driftId(item.fingerprint),
      fingerprint: item.fingerprint,
      lastFour: item.lastFour,
      organization: item.organization,
      project: item.project,
      kind: item.kind,
      firstSeenAt: row.firstSeenAt.toISOString(),
      acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
      acknowledgedBy: row.acknowledgedBy,
    };
  });
}

/** Administrators only: the list names every team and shows which of their keys Studio has never seen. */
export async function readRegistryDrift(actor: KeyActor, fetchImpl: typeof fetch = fetch): Promise<RegistryDrift> {
  if (!actor.isAdmin) throw new ForbiddenError();
  const items = (await currentDrift(fetchImpl)).map((item) => ({ ...item, fingerprint: shownFingerprint(item.fingerprint) }));
  // Newest first, so what appeared since the last look is on top.
  const newestFirst = (a: DriftItem, b: DriftItem) => (a.firstSeenAt === b.firstSeenAt ? 0 : a.firstSeenAt > b.firstSeenAt ? -1 : 1);
  return { pending: items.filter((item) => !item.acknowledgedAt).sort(newestFirst), known: items.filter((item) => item.acknowledgedAt) };
}

/**
 * Marks keys as known, or takes the mark off, for the keys the registry lists now; an id that is not among them is
 * ignored, so nothing can be marked in advance. The change and its audit event are one transaction.
 */
export async function acknowledgeRegistryDrift(input: { ids: string[] | "all"; acknowledged: boolean }, actor: KeyActor, fetchImpl: typeof fetch = fetch): Promise<{ changed: number }> {
  if (!actor.isAdmin) throw new ForbiddenError();
  const wanted = input.ids === "all" ? null : new Set(input.ids);
  const targets = (await currentDrift(fetchImpl)).filter((item) => (input.acknowledged ? item.acknowledgedAt === null : item.acknowledgedAt !== null) && (!wanted || wanted.has(item.id)));
  if (!targets.length) return { changed: 0 };
  await db.transaction(async (tx) => {
    await tx
      .update(registryFindings)
      .set(input.acknowledged ? { acknowledgedAt: new Date(), acknowledgedBy: actor.email } : { acknowledgedAt: null, acknowledgedBy: null })
      .where(inArray(registryFindings.fingerprint, targets.map((item) => item.fingerprint)));
    await tx.insert(auditEvents).values({
      actor: actor.email,
      action: input.acknowledged ? "registry_drift.acknowledge" : "registry_drift.restore",
      targetType: "registry",
      targetId: "drift",
      detail: { count: targets.length, keys: targets.map((item) => ({ organization: item.organization, project: item.project, lastFour: item.lastFour, fingerprint: shownFingerprint(item.fingerprint) })) },
    });
  });
  return { changed: targets.length };
}
