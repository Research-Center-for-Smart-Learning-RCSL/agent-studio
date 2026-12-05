import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, organizations, projectKeys, projects } from "@/db/schema";
import { ForbiddenError } from "./authz";
import { env } from "./env";
import { canManageOrganization } from "./org-admin";
import { allRegistryFingerprints, FINGERPRINT_PREFIX, fingerprintOf, lastFourOf, planImport, registryFingerprints, registryStatus, type ImportReason, type ImportReport, type ProjectKeyOverview } from "./project-key-rows";
import { fetchRegistry, isProjectKey, projectIdOfKey } from "./rcsl-registry";
import { logEvent, shortMessage } from "./request-log";
import { decryptSecret, encryptSecret } from "./secrets";

/**
 * Project keys held by Studio (docs/api-key-management.md). Nothing here returns, logs or audits a key: a key is
 * identified by its last four characters and the start of its fingerprint, and an error never quotes one.
 * Each function enforces who may act, so the rule is the same for every caller.
 */
export type KeyActor = { email: string; isAdmin: boolean; managedOrgIds: ReadonlySet<string> };

const mayManage = (actor: KeyActor, organizationId: string) => canManageOrganization(actor.isAdmin, actor.managedOrgIds, organizationId);

type KeyIdentity = { projectId: string; organizationId: string; fingerprint: string; lastFour: string };

/** What the audit log keeps of a key. `organizationId` and `projectId` are what let a manager see their own events. */
const identity = (row: KeyIdentity) => ({
  projectId: row.projectId,
  organizationId: row.organizationId,
  lastFour: row.lastFour,
  fingerprint: row.fingerprint.slice(0, FINGERPRINT_PREFIX),
});

export type KeyTarget = { projectId: string } | { organizationId: string; projectName: string };

export type AddedKey = { id: number; projectId: string; projectName: string; lastFour: string; status: "added" | "exists"; projectCreated: boolean };

/**
 * Adds a key after OpenAI confirms it and names the project it belongs to. A manager adds keys to existing projects
 * of their own organizations; only an administrator may create the project from the key. A key that is already held
 * changes nothing.
 */
export async function addProjectKey(input: { key: string; target: KeyTarget }, actor: KeyActor, fetchImpl: typeof fetch = fetch): Promise<AddedKey> {
  const key = input.key.trim();
  if (!isProjectKey(key)) throw new Error("這不是專案金鑰，應以 sk-proj- 或 sk-svcacct- 開頭");
  const target = input.target;

  let organizationId: string;
  let chosen: { id: string; organizationId: string; name: string; active: boolean } | undefined;
  if ("projectId" in target) {
    [chosen] = await db.select({ id: projects.id, organizationId: projects.organizationId, name: projects.name, active: projects.active }).from(projects).where(eq(projects.id, target.projectId));
    if (!chosen) throw new Error("專案不存在");
    if (!mayManage(actor, chosen.organizationId)) throw new ForbiddenError();
    if (!chosen.active) throw new Error("專案已停用");
    organizationId = chosen.organizationId;
  } else {
    if (!actor.isAdmin) throw new ForbiddenError();
    const [organization] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, target.organizationId));
    if (!organization) throw new Error("組織不存在");
    organizationId = organization.id;
  }

  const reported = await projectIdOfKey(key, fetchImpl);
  if (!reported) throw new Error("無法向 OpenAI 驗證這把金鑰，請確認金鑰有效且網路正常");
  if (chosen && reported !== chosen.id) throw new Error("這把金鑰屬於另一個 OpenAI 專案，不是所選的專案");
  const [known] = chosen ? [chosen] : await db.select({ id: projects.id, organizationId: projects.organizationId, name: projects.name, active: projects.active }).from(projects).where(eq(projects.id, reported));
  if (known && known.organizationId !== organizationId) throw new Error("此專案已存在於另一個組織");
  if (known && !known.active) throw new Error("專案已停用");
  const projectName = known?.name ?? (target as { projectName: string }).projectName;

  const fingerprint = fingerprintOf(key);
  const lastFour = lastFourOf(key);
  const sealed = encryptSecret(key);
  return db.transaction(async (tx) => {
    let projectCreated = false;
    if (!known) {
      const inserted = await tx.insert(projects).values({ id: reported, organizationId, name: projectName }).onConflictDoNothing().returning({ id: projects.id });
      projectCreated = inserted.length > 0;
      if (!projectCreated) {
        // Created by someone else a moment ago: it must be in this organization and usable.
        const [row] = await tx.select({ organizationId: projects.organizationId, active: projects.active }).from(projects).where(eq(projects.id, reported));
        if (!row || row.organizationId !== organizationId || !row.active) throw new Error("此專案已存在於另一個組織");
      } else {
        await tx.insert(auditEvents).values({ actor: actor.email, action: "project.add", targetType: "project", targetId: reported, detail: { organizationId, name: projectName, source: "project-key" } });
      }
    }
    const inserted = await tx
      .insert(projectKeys)
      .values({ projectId: reported, ciphertext: sealed, fingerprint, lastFour, createdBy: actor.email, verifiedAt: new Date() })
      .onConflictDoNothing()
      .returning({ id: projectKeys.id });
    if (!inserted[0]) {
      const [held] = await tx.select({ id: projectKeys.id }).from(projectKeys).where(and(eq(projectKeys.fingerprint, fingerprint), isNull(projectKeys.revokedAt)));
      return { id: held.id, projectId: reported, projectName, lastFour, status: "exists" as const, projectCreated };
    }
    await tx.insert(auditEvents).values({
      actor: actor.email,
      action: "project_key.add",
      targetType: "project_key",
      targetId: String(inserted[0].id),
      detail: { ...identity({ projectId: reported, organizationId, fingerprint, lastFour }), source: "manual" },
    });
    return { id: inserted[0].id, projectId: reported, projectName, lastFour, status: "added" as const, projectCreated };
  });
}

/** Asks OpenAI again whether the stored key still belongs to its project. A failure is audited and nothing is revoked. */
export async function verifyProjectKey(id: number, actor: KeyActor, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean }> {
  const [row] = await db
    .select({
      projectId: projectKeys.projectId,
      organizationId: projects.organizationId,
      ciphertext: projectKeys.ciphertext,
      fingerprint: projectKeys.fingerprint,
      lastFour: projectKeys.lastFour,
      revokedAt: projectKeys.revokedAt,
    })
    .from(projectKeys)
    .innerJoin(projects, eq(projects.id, projectKeys.projectId))
    .where(eq(projectKeys.id, id));
  if (!row) throw new Error("找不到金鑰");
  if (!mayManage(actor, row.organizationId)) throw new ForbiddenError();
  if (row.revokedAt || !row.ciphertext) throw new Error("金鑰已撤銷");

  const reported = await projectIdOfKey(decryptSecret(row.ciphertext), fetchImpl);
  if (reported === row.projectId) {
    await db.update(projectKeys).set({ verifiedAt: new Date() }).where(and(eq(projectKeys.id, id), isNull(projectKeys.revokedAt)));
    return { ok: true };
  }
  await db.insert(auditEvents).values({
    actor: actor.email,
    action: "project_key.verify_failed",
    targetType: "project_key",
    targetId: String(id),
    detail: { ...identity(row), reason: reported ? "other_project" : "refused" },
  });
  return { ok: false };
}

/**
 * Stops Studio from serving the key and removes the sealed value. The key stays valid at OpenAI until it is deleted
 * there, and the interface says so.
 */
export async function revokeProjectKey(id: number, actor: KeyActor): Promise<{ status: "revoked" | "already_revoked" }> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        projectId: projectKeys.projectId,
        organizationId: projects.organizationId,
        fingerprint: projectKeys.fingerprint,
        lastFour: projectKeys.lastFour,
        revokedAt: projectKeys.revokedAt,
      })
      .from(projectKeys)
      .innerJoin(projects, eq(projects.id, projectKeys.projectId))
      .where(eq(projectKeys.id, id))
      .for("update", { of: projectKeys });
    if (!row) throw new Error("找不到金鑰");
    if (!mayManage(actor, row.organizationId)) throw new ForbiddenError();
    if (row.revokedAt) return { status: "already_revoked" as const };
    await tx.update(projectKeys).set({ revokedAt: new Date(), revokedBy: actor.email, ciphertext: null }).where(eq(projectKeys.id, id));
    await tx.insert(auditEvents).values({ actor: actor.email, action: "project_key.revoke", targetType: "project_key", targetId: String(id), detail: identity(row) });
    return { status: "revoked" as const };
  });
}

/**
 * The active projects the actor may manage, each with its keys as metadata only, and how each key compares with the
 * RCSL registry while the Tablet still reads keys from there. An unreachable registry leaves the comparison empty.
 */
export async function projectKeyOverview(actor: KeyActor): Promise<ProjectKeyOverview> {
  if (!actor.isAdmin && !actor.managedOrgIds.size) return { projects: [], registryAvailable: true };
  const rows = await db
    .select({ projectId: projects.id, name: projects.name, organizationId: organizations.id, organizationName: organizations.name })
    .from(projects)
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .where(and(eq(projects.active, true), actor.isAdmin ? undefined : inArray(projects.organizationId, [...actor.managedOrgIds])))
    .orderBy(asc(organizations.name), asc(projects.name));
  const keyRows = rows.length
    ? await db
        .select({ id: projectKeys.id, projectId: projectKeys.projectId, lastFour: projectKeys.lastFour, fingerprint: projectKeys.fingerprint, createdBy: projectKeys.createdBy, createdAt: projectKeys.createdAt, verifiedAt: projectKeys.verifiedAt })
        .from(projectKeys)
        .where(and(inArray(projectKeys.projectId, rows.map((row) => row.projectId)), isNull(projectKeys.revokedAt)))
        .orderBy(asc(projectKeys.id))
    : [];

  let registry: Awaited<ReturnType<typeof fetchRegistry>> | null = null;
  try {
    registry = await fetchRegistry(env.rcslApi, env.rcslAuthorization);
  } catch (error) {
    logEvent("registry_unavailable", { message: shortMessage(error) });
  }
  const registeredAnywhere = registry ? allRegistryFingerprints(registry) : new Set<string>();
  return {
    registryAvailable: registry !== null,
    projects: rows.map((row) => {
      const registered = registry ? registryFingerprints(registry, row.organizationName, row.name) : null;
      return {
        ...row,
        registryKeys: registry ? (registered?.size ?? 0) : null,
        keys: keyRows
          .filter((key) => key.projectId === row.projectId)
          .map((key) => ({
            id: key.id,
            lastFour: key.lastFour,
            fingerprint: key.fingerprint.slice(0, FINGERPRINT_PREFIX),
            createdBy: key.createdBy,
            createdAt: key.createdAt.toISOString(),
            verifiedAt: key.verifiedAt?.toISOString() ?? null,
            registry: registry ? registryStatus(key.fingerprint, registeredAnywhere, registered) : null,
          })),
      };
    }),
  };
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}

/** How many keys are sent to OpenAI at once during an import. */
const IMPORT_CONCURRENCY = 8;

/**
 * One-time import of the registry's keys, administrators only. The registry's names are not trusted: OpenAI says which
 * project each key belongs to, and the key is filed under the Studio project with that identifier. A key whose project
 * Studio does not hold, or that OpenAI refuses, is reported and left out, never guessed.
 */
export async function importRegistryKeys(actor: KeyActor, fetchImpl: typeof fetch = fetch): Promise<ImportReport> {
  if (!actor.isAdmin) throw new ForbiddenError();
  // The registry is the only source of the keys, so without it there is nothing to import.
  const registry = await fetchRegistry(env.rcslApi, env.rcslAuthorization).catch(() => {
    throw new Error("無法讀取 RCSL 登錄表，匯入已中止");
  });
  const [studioProjects, stored] = await Promise.all([
    db.select({ id: projects.id, organizationId: projects.organizationId }).from(projects).where(eq(projects.active, true)),
    db.select({ fingerprint: projectKeys.fingerprint }).from(projectKeys).where(isNull(projectKeys.revokedAt)),
  ]);
  const organizationOf = new Map(studioProjects.map((project) => [project.id, project.organizationId]));
  const plan = planImport(registry, new Set(stored.map((row) => row.fingerprint)));

  const report: ImportReport = { imported: 0, present: 0, problems: [] };
  const problem = (item: { organization: string; project: string }, reason: ImportReason) => report.problems.push({ organization: item.organization, project: item.project, reason });
  const toConfirm: (typeof plan)[number][] = [];
  for (const item of plan) {
    if (item.outcome === "present") report.present++;
    else if (item.outcome === "to_verify") toConfirm.push(item);
    else problem(item, item.outcome);
  }

  const confirmed = await mapLimit(toConfirm, IMPORT_CONCURRENCY, async (item) => ({ item, reported: await projectIdOfKey(item.apiKey, fetchImpl) }));
  for (const { item, reported } of confirmed) {
    if (!reported) {
      problem(item, "refused");
      continue;
    }
    const organizationId = organizationOf.get(reported);
    if (!organizationId) {
      problem(item, "unknown_project");
      continue;
    }
    const fingerprint = fingerprintOf(item.apiKey);
    const lastFour = lastFourOf(item.apiKey);
    const sealed = encryptSecret(item.apiKey);
    const outcome = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(projectKeys)
        .values({ projectId: reported, ciphertext: sealed, fingerprint, lastFour, createdBy: actor.email, verifiedAt: new Date() })
        .onConflictDoNothing()
        .returning({ id: projectKeys.id });
      if (!inserted[0]) return "present" as const;
      await tx.insert(auditEvents).values({
        actor: actor.email,
        action: "project_key.import",
        targetType: "project_key",
        targetId: String(inserted[0].id),
        // The names the registry used are kept because they can differ from Studio's.
        detail: { ...identity({ projectId: reported, organizationId, fingerprint, lastFour }), source: "rcsl-registry", registryOrganization: item.organization, registryProject: item.project },
      });
      return "imported" as const;
    });
    if (outcome === "imported") report.imported++;
    else report.present++;
  }
  report.problems.sort((a, b) => a.organization.localeCompare(b.organization) || a.project.localeCompare(b.project));
  return report;
}
