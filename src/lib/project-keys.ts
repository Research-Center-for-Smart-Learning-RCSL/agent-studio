import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, organizations, projectKeys, projects, registryFindings } from "@/db/schema";
import { ForbiddenError } from "./authz";
import { env } from "./env";
import { canManageOrganization } from "./org-admin";
import { allRegistryFingerprints, FINGERPRINT_PREFIX, fingerprintOf, lastFourOf, planImport, planTeams, registryFingerprints, registryGaps, registryStatus, type ImportReason, type ImportReport, type ProjectKeyOverview } from "./project-key-rows";
import { fetchRegistry, isProjectKey, nameKey, projectIdOfKey } from "./rcsl-registry";
import type { Check } from "./registry-drift";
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

/**
 * Someone who may not manage a key or project is told the same thing whether or not it exists, so that the answer
 * cannot be used to find out what other organizations hold. Only an administrator, who may see everything, is told
 * that something is missing.
 */
const missing = (actor: KeyActor, message: string) => (actor.isAdmin ? new Error(message) : new ForbiddenError());

/** What the audit log keeps of a key. `organizationId` and `projectId` are what let a manager see their own events. */
const identity = (row: KeyIdentity) => ({
  projectId: row.projectId,
  organizationId: row.organizationId,
  lastFour: row.lastFour,
  fingerprint: row.fingerprint.slice(0, FINGERPRINT_PREFIX),
});

export type KeyTarget =
  | { projectId: string }
  | { organizationId: string; projectName: string }
  // A team the registry does not list: the identifier typed is checked with the key, and nothing is created unless OpenAI accepts the pair.
  | { newOrganization: { id: string; name: string }; projectName: string };

export type AddedKey = { id: number; projectId: string; projectName: string; lastFour: string; status: "added" | "exists"; projectCreated: boolean; organizationCreated: boolean };

/**
 * Adds a key after OpenAI confirms it and names the project it belongs to. A manager adds keys to existing projects
 * of their own organizations; only an administrator may create the project from the key, or the organization with
 * its first project. A key that is already held changes nothing.
 */
export async function addProjectKey(input: { key: string; target: KeyTarget }, actor: KeyActor, fetchImpl: typeof fetch = fetch): Promise<AddedKey> {
  const key = input.key.trim();
  if (!isProjectKey(key)) throw new Error("這不是專案金鑰，應以 sk-proj- 或 sk-svcacct- 開頭");
  const target = input.target;

  let organizationId: string;
  let chosen: { id: string; organizationId: string; name: string; active: boolean } | undefined;
  let fresh: { id: string; name: string } | null = null;
  if ("projectId" in target) {
    [chosen] = await db.select({ id: projects.id, organizationId: projects.organizationId, name: projects.name, active: projects.active }).from(projects).where(eq(projects.id, target.projectId));
    if (!chosen) throw missing(actor, "專案不存在");
    if (!mayManage(actor, chosen.organizationId)) throw new ForbiddenError();
    if (!chosen.active) throw new Error("專案已停用");
    organizationId = chosen.organizationId;
  } else if ("newOrganization" in target) {
    if (!actor.isAdmin) throw new ForbiddenError();
    fresh = { id: target.newOrganization.id.trim(), name: target.newOrganization.name.trim() };
    const held = await db.select({ id: organizations.id, name: organizations.name }).from(organizations);
    if (held.some((o) => o.id === fresh!.id)) throw new Error("組織 ID 已存在");
    if (held.some((o) => nameKey(o.name) === nameKey(fresh!.name))) throw new Error("已有同名組織，請改用現有組織");
    organizationId = fresh.id;
  } else {
    if (!actor.isAdmin) throw new ForbiddenError();
    const [organization] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, target.organizationId));
    if (!organization) throw new Error("組織不存在");
    organizationId = organization.id;
  }

  // For a new organization the identifier goes with the key, so OpenAI refuses a pair that does not belong together.
  const reported = await projectIdOfKey(key, fetchImpl, fresh?.id);
  if (!reported) throw new Error(fresh ? "無法向 OpenAI 驗證這把金鑰與組織 ID，請確認金鑰有效、組織 ID 正確且網路正常" : "無法向 OpenAI 驗證這把金鑰，請確認金鑰有效且網路正常");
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
    let organizationCreated = false;
    if (fresh) {
      const insertedOrganization = await tx.insert(organizations).values(fresh).onConflictDoNothing().returning({ id: organizations.id });
      if (!insertedOrganization.length) throw new Error("組織 ID 已存在");
      await tx.insert(auditEvents).values({ actor: actor.email, action: "organization.add", targetType: "organization", targetId: fresh.id, detail: { name: fresh.name, source: "project-key" } });
      organizationCreated = true;
    }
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
      return { id: held.id, projectId: reported, projectName, lastFour, status: "exists" as const, projectCreated, organizationCreated };
    }
    await tx.insert(auditEvents).values({
      actor: actor.email,
      action: "project_key.add",
      targetType: "project_key",
      targetId: String(inserted[0].id),
      detail: { ...identity({ projectId: reported, organizationId, fingerprint, lastFour }), source: "manual" },
    });
    return { id: inserted[0].id, projectId: reported, projectName, lastFour, status: "added" as const, projectCreated, organizationCreated };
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
  if (!row) throw missing(actor, "找不到金鑰");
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
    if (!row) throw missing(actor, "找不到金鑰");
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
  // Across every project, not only the ones shown: a key can be filed under a project this user does not manage.
  const everyKey = registry ? await db.select({ projectId: projectKeys.projectId, fingerprint: projectKeys.fingerprint, revokedAt: projectKeys.revokedAt }).from(projectKeys) : [];
  const live = new Map(everyKey.filter((key) => !key.revokedAt).map((key) => [key.fingerprint, key.projectId]));
  const revoked = new Set(everyKey.filter((key) => key.revokedAt).map((key) => key.fingerprint));
  return {
    registryAvailable: registry !== null,
    projects: rows.map((row) => {
      const registered = registry ? registryFingerprints(registry, row.organizationName, row.name) : null;
      return {
        ...row,
        registryKeys: registry ? (registered?.size ?? 0) : null,
        registryGaps: registry ? registryGaps(registry, row.organizationName, row.name, row.projectId, live, revoked) : null,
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
 * Keeps what OpenAI said about keys the import did not store, so the admin page can say why a registry key is still not
 * in Studio without asking OpenAI itself (docs/api-key-management.md, drift detection). The next import overwrites it.
 */
async function recordChecks(results: { fingerprint: string; result: Check }[]) {
  if (!results.length) return;
  const checkedAt = new Date();
  await db
    .insert(registryFindings)
    .values(results.map(({ fingerprint, result }) => ({ fingerprint, checkResult: result, checkedAt })))
    .onConflictDoUpdate({ target: registryFindings.fingerprint, set: { checkResult: sql`excluded.check_result`, checkedAt: sql`excluded.checked_at` } });
}

/** What an administrator decides about registry teams Studio does not hold yet; see `importRegistryKeys`. */
export type Adoption = {
  /** The OpenAI organization id of each team to bring in, by the team's label in the registry. */
  organizations: Record<string, string>;
  /** Project names to use instead of the proposed ones, by OpenAI project id. */
  names: Record<string, string>;
};

export const NO_ADOPTION: Adoption = { organizations: {}, names: {} };

/** Longest names Studio keeps, as the forms that create them allow. */
const ORGANIZATION_NAME_MAX = 300;
const PROJECT_NAME_MAX = 150;

type Filing = { item: { organization: string; project: string; apiKey: string }; reported: string; organizationId: string; adopt: { projectName: string } | null };

/**
 * Import of the registry's keys, administrators only. The registry's names are not trusted: OpenAI says which project
 * each key belongs to, and the key is filed under the Studio project with that identifier. A key OpenAI refuses is
 * reported and left out, never guessed, and so is a key revoked in Studio, which must not come back.
 *
 * A key whose project Studio does not hold is reported with its team, so the team can be brought in on a later run:
 * `adoption` gives the OpenAI organization id of such a team, which OpenAI does not reveal from a key. The id is checked
 * against every key of the team (OpenAI refuses a key sent with the id of another organization) before the organization
 * and its projects are created, so a mistyped or swapped id creates nothing.
 */
export async function importRegistryKeys(actor: KeyActor, fetchImpl: typeof fetch = fetch, adoption: Adoption = NO_ADOPTION): Promise<ImportReport> {
  if (!actor.isAdmin) throw new ForbiddenError();
  // The registry is the only source of the keys, so without it there is nothing to import.
  const registry = await fetchRegistry(env.rcslApi, env.rcslAuthorization).catch(() => {
    throw new Error("無法讀取 RCSL 登錄表，匯入已中止");
  });
  const [studioProjects, studioOrganizations, stored, revoked] = await Promise.all([
    db.select({ id: projects.id, organizationId: projects.organizationId }).from(projects).where(eq(projects.active, true)),
    db.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.active, true)),
    db.select({ fingerprint: projectKeys.fingerprint }).from(projectKeys).where(isNull(projectKeys.revokedAt)),
    db.select({ fingerprint: projectKeys.fingerprint }).from(projectKeys).where(isNotNull(projectKeys.revokedAt)),
  ]);
  const organizationOf = new Map(studioProjects.map((project) => [project.id, project.organizationId]));
  const plan = planImport(registry, new Set(stored.map((row) => row.fingerprint)), new Set(revoked.map((row) => row.fingerprint)));

  const report: ImportReport = { imported: 0, present: 0, revoked: 0, adopted: { organizations: 0, projects: 0 }, problems: [], teams: [] };
  const problem = (item: { organization: string; project: string }, reason: ImportReason) => report.problems.push({ organization: item.organization, project: item.project, reason });
  const toConfirm: (typeof plan)[number][] = [];
  for (const item of plan) {
    if (item.outcome === "present") report.present++;
    else if (item.outcome === "revoked") report.revoked++;
    else if (item.outcome === "to_verify") toConfirm.push(item);
    else problem(item, item.outcome);
  }

  const confirmed = await mapLimit(toConfirm, IMPORT_CONCURRENCY, async (item) => ({ item, reported: await projectIdOfKey(item.apiKey, fetchImpl) }));
  const filings: Filing[] = [];
  const strangers: { item: Filing["item"]; reported: string }[] = [];
  for (const { item, reported } of confirmed) {
    if (!reported) problem(item, "refused");
    else if (organizationOf.has(reported)) filings.push({ item, reported, organizationId: organizationOf.get(reported)!, adopt: null });
    else strangers.push({ item, reported });
  }

  // Keys of projects Studio does not hold: each team that was given an organization id has that id checked against its keys.
  const proposed = new Map(planTeams(strangers.map(({ item, reported }) => ({ organization: item.organization, project: item.project, projectId: reported })), studioOrganizations).flatMap((team) => team.projects.map((p) => [`${team.registryOrganization}\n${p.projectId}`, p.name] as const)));
  const given = (item: Filing["item"]) => (Object.hasOwn(adoption.organizations, item.organization) ? adoption.organizations[item.organization] : undefined);
  const checks = await mapLimit(
    strangers.filter(({ item }) => given(item)),
    IMPORT_CONCURRENCY,
    async (stranger) => ({ stranger, checked: await projectIdOfKey(stranger.item.apiKey, fetchImpl, given(stranger.item)) }),
  );
  const accepted = new Set(checks.filter(({ stranger, checked }) => checked === stranger.reported).map(({ stranger }) => stranger));
  const left: typeof strangers = [];
  for (const stranger of strangers) {
    const { item, reported } = stranger;
    if (accepted.has(stranger)) {
      const name = (Object.hasOwn(adoption.names, reported) ? adoption.names[reported].trim() : "") || proposed.get(`${item.organization}\n${reported}`) || reported;
      filings.push({ item, reported, organizationId: given(item)!, adopt: { projectName: name.slice(0, PROJECT_NAME_MAX) } });
    } else {
      problem(item, given(item) ? "organization_mismatch" : "unknown_project");
      left.push(stranger);
    }
  }

  const created: { id: string; name: string }[] = [];
  for (const { item, reported, organizationId, adopt } of filings) {
    const fingerprint = fingerprintOf(item.apiKey);
    const lastFour = lastFourOf(item.apiKey);
    const sealed = encryptSecret(item.apiKey);
    const outcome = await db.transaction(async (tx) => {
      let organizationCreated = false;
      let projectCreated = false;
      if (adopt) {
        // Everything that could refuse is read first, so a refusal leaves nothing half made.
        const [organization] = await tx.select({ active: organizations.active }).from(organizations).where(eq(organizations.id, organizationId));
        const [project] = await tx.select({ organizationId: projects.organizationId, active: projects.active }).from(projects).where(eq(projects.id, reported));
        if ((organization && !organization.active) || (project && (project.organizationId !== organizationId || !project.active))) return { result: "conflict" as const, organizationCreated, projectCreated };
        if (!organization) {
          const name = item.organization.slice(0, ORGANIZATION_NAME_MAX);
          await tx.insert(organizations).values({ id: organizationId, name });
          await tx.insert(auditEvents).values({ actor: actor.email, action: "organization.add", targetType: "organization", targetId: organizationId, detail: { name, source: "rcsl-registry" } });
          organizationCreated = true;
        }
        if (!project) {
          await tx.insert(projects).values({ id: reported, organizationId, name: adopt.projectName });
          await tx.insert(auditEvents).values({ actor: actor.email, action: "project.add", targetType: "project", targetId: reported, detail: { organizationId, name: adopt.projectName, source: "rcsl-registry" } });
          projectCreated = true;
        }
      }
      const inserted = await tx
        .insert(projectKeys)
        .values({ projectId: reported, ciphertext: sealed, fingerprint, lastFour, createdBy: actor.email, verifiedAt: new Date() })
        .onConflictDoNothing()
        .returning({ id: projectKeys.id });
      if (!inserted[0]) return { result: "present" as const, organizationCreated, projectCreated };
      await tx.insert(auditEvents).values({
        actor: actor.email,
        action: "project_key.import",
        targetType: "project_key",
        targetId: String(inserted[0].id),
        // The names the registry used are kept because they can differ from Studio's.
        detail: { ...identity({ projectId: reported, organizationId, fingerprint, lastFour }), source: "rcsl-registry", registryOrganization: item.organization, registryProject: item.project },
      });
      return { result: "imported" as const, organizationCreated, projectCreated };
    });
    if (outcome.organizationCreated) {
      report.adopted.organizations++;
      created.push({ id: organizationId, name: item.organization });
    }
    if (outcome.projectCreated) report.adopted.projects++;
    if (outcome.result === "imported") report.imported++;
    else if (outcome.result === "present") report.present++;
    else problem(item, "conflict");
  }

  // Only a note, so failing to write it must not hide an import that has already been done.
  try {
    await recordChecks([
      ...confirmed.filter(({ reported }) => !reported).map(({ item }) => ({ fingerprint: fingerprintOf(item.apiKey), result: "refused" as const })),
      ...left.map(({ item }) => ({ fingerprint: fingerprintOf(item.apiKey), result: "unknown_project" as const })),
    ]);
  } catch (error) {
    logEvent("registry_checks_not_recorded", { message: shortMessage(error) });
  }

  report.teams = planTeams(left.map(({ item, reported }) => ({ organization: item.organization, project: item.project, projectId: reported })), [...studioOrganizations, ...created]);
  report.problems.sort((a, b) => a.organization.localeCompare(b.organization) || a.project.localeCompare(b.project));
  return report;
}
