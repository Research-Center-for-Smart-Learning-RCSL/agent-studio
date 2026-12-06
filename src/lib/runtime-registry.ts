import "server-only";
import { eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { organizations, projectKeys, projects } from "@/db/schema";
import { env } from "./env";
import { fingerprintOf } from "./project-key-rows";
import { composeRegistry, type Composed, type StudioKey } from "./registry-overlay";
import { fetchRegistry } from "./rcsl-registry";
import { logEvent, shortMessage } from "./request-log";
import { decryptSecret } from "./secrets";

async function studioKeys(): Promise<{ keys: StudioKey[]; revoked: Set<string> }> {
  const [live, gone] = await Promise.all([
    db
      .select({
        id: projectKeys.id,
        fingerprint: projectKeys.fingerprint,
        ciphertext: projectKeys.ciphertext,
        projectId: projects.id,
        projectName: projects.name,
        projectActive: projects.active,
        organizationName: organizations.name,
        organizationActive: organizations.active,
      })
      .from(projectKeys)
      .innerJoin(projects, eq(projects.id, projectKeys.projectId))
      .innerJoin(organizations, eq(organizations.id, projects.organizationId))
      .where(isNull(projectKeys.revokedAt)),
    db.select({ fingerprint: projectKeys.fingerprint }).from(projectKeys).where(isNotNull(projectKeys.revokedAt)),
  ]);
  const keys: StudioKey[] = [];
  for (const row of live) {
    try {
      const apiKey = decryptSecret(row.ciphertext!);
      if (fingerprintOf(apiKey) !== row.fingerprint) throw new Error("fingerprint mismatch");
      keys.push({ id: row.id, fingerprint: row.fingerprint, apiKey, projectId: row.projectId, projectName: row.projectName, organizationName: row.organizationName, active: row.projectActive && row.organizationActive });
    } catch (error) {
      // One unreadable key must not take the list away from every device; the registry's own entry for it, if any, is served.
      logEvent("registry_overlay_key_unreadable", { keyId: row.id, message: shortMessage(error) });
    }
  }
  return { keys, revoked: new Set(gone.map((row) => row.fingerprint)) };
}

/**
 * The registry's keys and names with Studio's keys laid over them: what the devices are served once Studio answers for
 * the registry's /openai. Throws when the registry cannot be read, because serving only Studio's keys would silently
 * take every other team's key from the devices.
 */
export async function readRegistryOverlay(fetchImpl: typeof fetch = fetch): Promise<Composed> {
  const [registry, { keys, revoked }] = await Promise.all([fetchRegistry(env.rcslApi, env.rcslAuthorization, fetchImpl), studioKeys()]);
  return composeRegistry(keys, registry, revoked);
}
