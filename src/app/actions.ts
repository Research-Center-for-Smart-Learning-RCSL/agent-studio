"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { announcements, auditEvents, memberships, modelPresets, projects, secrets, users, type SecretGrant } from "@/db/schema";
import { noRemovedResources, removedAny, withoutProjectResources } from "@/lib/agent-copy-tools";
import { agentSettingsSchema } from "@/lib/agent-settings";
import { maxAnnouncementId, parseAnnouncement, sameText } from "@/lib/announcements";
import {
  createAgent,
  getAgent,
  getVersion,
  publishVersion,
  saveVersion,
  setArchived,
  updateAgentMeta,
} from "@/lib/agents";
import { can, ForbiddenError, requireAdmin, requireManager, requireProjectRole, requireUser, type CurrentUser } from "@/lib/authz";
import { canGrantSecret, canManageOrganization, canManageSecret, newSecretOwner, projectsOutsideOrganization, roleFitsScope } from "@/lib/org-admin";
import { mcpServerUrl, validMcpCredentialField } from "@/lib/mcp-credentials";
import { initialModel, maxModelPresets, parseModelPresets } from "@/lib/models";
import { limitViolations, limitsOf } from "@/lib/model-limits";
import { PRICING_SOURCE_URL, parseStandardPrices } from "@/lib/model-price";
import { logEvent, shortMessage } from "@/lib/request-log";
import { sanitizeTools, toRuntimeMessages } from "@/lib/openai-shape";
import { addProjectKey, importRegistryKeys, revokeProjectKey, verifyProjectKey } from "@/lib/project-keys";
import { addOrganization, addProjectFromRegistry } from "@/lib/rcsl";
import { encryptSecret, validateToolSecrets } from "@/lib/secrets";
import { checkSettings, settingsCheckConfigured } from "@/lib/settings-check";

export type ActionResult<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

async function run<T>(action: string, fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (error instanceof ForbiddenError) {
      logEvent("action_failed", { action, kind: "forbidden" });
      return { ok: false, error: "沒有權限" };
    }
    if (error instanceof z.ZodError) {
      logEvent("action_failed", { action, kind: "validation", message: shortMessage(error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")) });
      return { ok: false, error: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
    }
    // redirect() and notFound() must propagate.
    if (error && typeof error === "object" && "digest" in error) throw error;
    logEvent("action_failed", { action, kind: "error", message: shortMessage(error) });
    return { ok: false, error: (error as Error).message };
  }
}

const messageSchema = z.object({
  role: z.enum(["developer", "system", "user", "assistant"]),
  content: z.union([z.string(), z.array(z.record(z.string(), z.unknown()))]),
});

const versionSchema = z.object({
  model: z.string().trim().min(1, "必填"),
  instructions: z.array(messageSchema),
  tools: z.array(z.record(z.string(), z.unknown()).refine((t) => typeof t.type === "string", "每個工具都要有 type")),
  settings: agentSettingsSchema,
  note: z.string().max(500).optional(),
});

async function validateVersion(projectId: string, input: unknown) {
  const parsed = versionSchema.parse(input);
  // Reject what the runtime could not send, at save time rather than in class.
  toRuntimeMessages(parsed.instructions);
  await validateToolSecrets(projectId, sanitizeTools(parsed.tools));
  return parsed;
}

/** New agents start on the first preset model, or on the most used one when no presets are configured. */
async function defaultModel(): Promise<string> {
  const presets = await db.select({ model: modelPresets.model, costly: modelPresets.costly }).from(modelPresets).orderBy(asc(modelPresets.position)).limit(1);
  return initialModel(presets, await mostUsedModel());
}

async function mostUsedModel(): Promise<string> {
  const rows = await db.execute<{ model: string }>(sql`
    select v.model from agents a
    join agent_versions v on v.agent_id = a.id and v.version = a.published_version
    where a.archived_at is null
    group by v.model order by count(*) desc limit 1`);
  return rows.rows[0]?.model ?? "gpt-5.2";
}

async function projectOf(agentId: string) {
  const found = await getAgent(agentId);
  if (!found) throw new Error("agent 不存在");
  return found.agent.projectId;
}

/** A preset model refuses some settings (measured, see docs/design.md); a new version must not carry them. */
async function requireWithinModelLimits(version: { model: string; settings: z.infer<typeof agentSettingsSchema> }) {
  const presets = await db.select({ model: modelPresets.model, limits: modelPresets.limits }).from(modelPresets);
  const violations = limitViolations(version.settings, limitsOf(version.model, presets), version.model);
  if (violations.length) throw new Error(violations.join("；"));
}

export async function saveVersionAction(agentId: string, input: unknown, publish: boolean) {
  return run("saveVersionAction", async () => {
    const projectId = await projectOf(agentId);
    const user = await requireProjectRole(projectId, "editor");
    const validated = await validateVersion(projectId, input);
    await requireWithinModelLimits(validated);
    const version = await saveVersion(agentId, validated, user.email, publish);
    revalidatePath(`/agents/${agentId}`);
    return version;
  });
}

/** Try the draft's model and settings against OpenAI with one tiny request, so a refusal shows before a chat does. */
export async function checkSettingsAction(agentId: string, input: unknown) {
  return run("checkSettingsAction", async () => {
    const found = await getAgent(agentId);
    if (!found) throw new Error("agent 不存在");
    await requireProjectRole(found.agent.projectId, "editor");
    // Each check is a billed request on the project's key; an archived agent or an inactive project has no use for it.
    if (found.agent.archivedAt || !found.projectActive) throw new Error("agent 已封存或專案已停用");
    if (!settingsCheckConfigured()) throw new Error("settings check is not configured");
    const { model, settings } = z.object({ model: z.string().trim().min(1), settings: agentSettingsSchema }).parse(input);
    return checkSettings(found.organizationName, found.projectName, model, settings);
  });
}

export async function publishVersionAction(agentId: string, version: number) {
  return run("publishVersionAction", async () => {
    const projectId = await projectOf(agentId);
    const user = await requireProjectRole(projectId, "editor");
    const stored = await getVersion(agentId, version);
    if (!stored) throw new Error(`version ${version} does not exist`);
    await validateVersion(projectId, stored);
    await publishVersion(agentId, version, user.email);
    revalidatePath(`/agents/${agentId}`);
  });
}

export async function updateAgentMetaAction(agentId: string, meta: { name: string; description: string }) {
  return run("updateAgentMetaAction", async () => {
    const user = await requireProjectRole(await projectOf(agentId), "editor");
    const parsed = z.object({ name: z.string().trim().min(1), description: z.string().max(2000) }).parse(meta);
    await updateAgentMeta(agentId, parsed, user.email);
    revalidatePath(`/agents/${agentId}`);
  });
}

export async function setArchivedAction(agentId: string, archived: boolean) {
  return run("setArchivedAction", async () => {
    const user = await requireProjectRole(await projectOf(agentId), "editor");
    await setArchived(agentId, archived, user.email);
    revalidatePath(`/agents/${agentId}`);
    revalidatePath("/");
  });
}

export async function createAgentAction(projectId: string, name: string) {
  return run("createAgentAction", async () => {
    const user = await requireProjectRole(projectId, "editor");
    const initial = await validateVersion(projectId, {
      model: await defaultModel(),
      instructions: [{ role: "developer", content: "" }],
      tools: [],
      settings: {},
    });
    const id = await createAgent(projectId, z.string().trim().min(1).parse(name), user.email, initial);
    revalidatePath("/");
    return id;
  });
}

export async function copyAgentAction(agentId: string, version: number, targetProjectId?: string) {
  return run("copyAgentAction", async () => {
    const user = await requireUser();
    const source = await getAgent(z.string().min(1).parse(agentId));
    if (!source || !can(user, source.agent.projectId, "viewer")) throw new ForbiddenError();
    const projectId = z.string().min(1).optional().parse(targetProjectId) ?? source.agent.projectId;
    if (!can(user, projectId, "editor")) throw new ForbiddenError();

    const selected = await getVersion(agentId, z.number().int().min(1).max(2_147_483_647).parse(version));
    if (!selected) throw new Error("來源版本不存在");
    // Files, vector stores and skills live in the source project's OpenAI account; another project cannot use them.
    const { tools, instructions, removed } = projectId === source.agent.projectId
      ? { tools: selected.tools, instructions: selected.instructions, removed: noRemovedResources() }
      : withoutProjectResources({ tools: selected.tools, instructions: selected.instructions });
    const initial = await validateVersion(projectId, {
      ...selected,
      instructions,
      tools,
      note: `複製自 ${agentId}`,
    });
    const id = await createAgent(projectId, source.agent.name, user.email, initial, {
      id: agentId,
      version: selected.version,
      description: source.agent.description,
      ...(removedAny(removed) && { removed }),
    });
    revalidatePath("/");
    return { id, removed };
  });
}

// Admin

// A NUL byte is valid JSON text but not valid in PostgreSQL text, and these strings reach the audit log.
const registryText = z.string().trim().min(1, "必填").max(300).refine((s) => !s.includes("\0"), "不可包含空字元");

const addProjectSchema = z.object({
  organizationId: z.string().min(1),
  registryOrganization: registryText,
  registryProject: registryText,
});

/** Adds a project from the RCSL registry to one of Studio's organizations; its OpenAI project id is read back with the project's own key. */
export async function addProjectAction(input: unknown) {
  return run("addProjectAction", async () => {
    const admin = await requireAdmin();
    const added = await addProjectFromRegistry(addProjectSchema.parse(input), admin.email);
    revalidatePath("/admin");
    revalidatePath("/");
    return added;
  });
}

const addOrganizationSchema = z.object({
  id: z.string().trim().regex(/^org-[A-Za-z0-9]+$/, "組織 ID 的格式應為 org-…"),
  name: registryText,
});

export async function addOrganizationAction(input: unknown) {
  return run("addOrganizationAction", async () => {
    const admin = await requireAdmin();
    const parsed = addOrganizationSchema.parse(input);
    await addOrganization(parsed, admin.email);
    revalidatePath("/admin");
    revalidatePath("/");
    return { id: parsed.id };
  });
}

// Project keys (docs/api-key-management.md). The shape is checked here so a malformed value never reaches OpenAI, and
// the messages name the field, never the value. No result below carries a key.
const projectKeyText = z.string().trim().regex(/^[A-Za-z0-9_-]{20,300}$/, "金鑰格式不正確");

const addProjectKeySchema = z
  .object({
    key: projectKeyText,
    projectId: z.string().min(1).optional(),
    organizationId: z.string().min(1).optional(),
    projectName: registryText.max(150, "專案名稱過長").optional(),
  })
  .refine(
    (value) => (value.projectId !== undefined && value.organizationId === undefined && value.projectName === undefined) || (value.projectId === undefined && value.organizationId !== undefined && value.projectName !== undefined),
    "請選擇專案，或選擇組織並輸入新專案名稱",
  );

const keyIdSchema = z.number().int().positive();

/** An administrator or a manager of the project's organization adds a key to a project; an administrator may also create the project. */
export async function addProjectKeyAction(input: unknown) {
  return run("addProjectKeyAction", async () => {
    const user = await requireManager();
    const parsed = addProjectKeySchema.parse(input);
    const target = parsed.projectId !== undefined ? { projectId: parsed.projectId } : { organizationId: parsed.organizationId!, projectName: parsed.projectName! };
    const added = await addProjectKey({ key: parsed.key, target }, user);
    revalidatePath("/admin");
    revalidatePath("/");
    return added;
  });
}

export async function verifyProjectKeyAction(id: unknown) {
  return run("verifyProjectKeyAction", async () => {
    const user = await requireManager();
    const result = await verifyProjectKey(keyIdSchema.parse(id), user);
    revalidatePath("/admin");
    return result;
  });
}

export async function revokeProjectKeyAction(id: unknown) {
  return run("revokeProjectKeyAction", async () => {
    const user = await requireManager();
    const result = await revokeProjectKey(keyIdSchema.parse(id), user);
    revalidatePath("/admin");
    return result;
  });
}

// The keys are the registry's own labels, so they are not trimmed: the import looks a team up by its label as listed.
const adoptionSchema = z
  .object({
    organizations: z.record(z.string().min(1).max(300), z.string().trim().regex(/^org-[A-Za-z0-9]+$/, "組織 ID 的格式應為 org-…")),
    names: z.record(z.string().min(1).max(100), registryText.max(150, "專案名稱過長")),
  })
  .refine((value) => Object.keys(value.organizations).length <= 200 && Object.keys(value.names).length <= 1000, "資料過多");

/**
 * Administrators only: the registry's keys are checked one by one and the ones OpenAI confirms are stored. With
 * `adoption`, the teams it names are also brought into Studio, after their organization id is checked against their keys.
 */
export async function importRegistryKeysAction(input?: unknown) {
  return run("importRegistryKeysAction", async () => {
    const admin = await requireAdmin();
    const report = await importRegistryKeys(admin, undefined, input === undefined ? undefined : adoptionSchema.parse(input));
    revalidatePath("/admin");
    return report;
  });
}

/** The organization a project belongs to, or null when there is no such project. */
async function organizationOfProject(projectId: string): Promise<string | null> {
  const [project] = await db.select({ organizationId: projects.organizationId }).from(projects).where(eq(projects.id, projectId));
  return project?.organizationId ?? null;
}

/** An organization manager's own access is changed by an admin, so a manager cannot lock themselves out or raise themselves. */
function checkNotSelf(actor: CurrentUser, targetEmail: string) {
  if (!actor.isAdmin && targetEmail === actor.email) throw new Error("不能修改自己的權限");
}

/**
 * Grants several people a role over whole organizations, or over projects of one organization, all or nothing.
 * A grant that changes nothing is skipped, and the audit event keeps the role it replaced so it can be undone.
 */
export async function addMembershipsAction(input: { emails: string[]; scope: "organization" | "project"; organizationIds: string[]; projectIds: string[]; role: "viewer" | "editor" | "manager" }) {
  return run("addMembershipsAction", async () => {
    const admin = await requireManager();
    const parsed = z
      .object({
        emails: z.array(z.string().trim().toLowerCase().email()).min(1).max(50),
        scope: z.enum(["organization", "project"]),
        organizationIds: z.array(z.string().min(1)).min(1).max(50),
        projectIds: z.array(z.string().min(1)).max(200),
        role: z.enum(["viewer", "editor", "manager"]),
      })
      .refine((value) => value.scope === "organization" || (new Set(value.organizationIds).size === 1 && value.projectIds.length > 0), "請選擇一個組織與至少一個專案")
      .parse(input);
    if (!roleFitsScope(parsed.scope, parsed.role)) throw new Error("組織管理者只能授予整個組織");
    const emails = [...new Set(parsed.emails)];
    const organizationIds = [...new Set(parsed.organizationIds)];
    const projectIds = parsed.scope === "project" ? [...new Set(parsed.projectIds)] : [];
    for (const organizationId of organizationIds) if (!canManageOrganization(admin.isAdmin, admin.managedOrgIds, organizationId)) throw new ForbiddenError();
    for (const email of emails) checkNotSelf(admin, email);
    const targets = parsed.scope === "organization" ? organizationIds : projectIds;
    if (emails.length * targets.length > 200) throw new Error("一次最多 200 筆授權");

    let granted = 0;
    await db.transaction(async (tx) => {
      if (projectIds.length) {
        // Read under the same transaction and lock: a change of the project's organization must not slip in between the check and the write.
        const known = await tx.select({ id: projects.id, organizationId: projects.organizationId }).from(projects).where(inArray(projects.id, projectIds)).for("share");
        if (projectsOutsideOrganization(projectIds, known, organizationIds[0]).length) throw new Error("所選專案不屬於這個組織");
      }
      await tx.insert(users).values(emails.map((email) => ({ email }))).onConflictDoNothing();
      const held = await tx
        .select({ userEmail: memberships.userEmail, organizationId: memberships.organizationId, projectId: memberships.projectId, role: memberships.role })
        .from(memberships)
        .where(and(inArray(memberships.userEmail, emails), inArray(parsed.scope === "organization" ? memberships.organizationId : memberships.projectId, targets)));
      const previous = new Map(held.map((m) => [`${m.userEmail}|${m.organizationId ?? m.projectId}`, m.role]));
      for (const email of emails) {
        for (const scopeId of targets) {
          const before = previous.get(`${email}|${scopeId}`) ?? null;
          if (before === parsed.role) continue;
          if (parsed.scope === "organization") {
            await tx.insert(memberships).values({ userEmail: email, role: parsed.role, organizationId: scopeId }).onConflictDoUpdate({ target: [memberships.userEmail, memberships.organizationId], set: { role: parsed.role } });
          } else {
            await tx.insert(memberships).values({ userEmail: email, role: parsed.role, projectId: scopeId }).onConflictDoUpdate({ target: [memberships.userEmail, memberships.projectId], set: { role: parsed.role } });
          }
          await tx.insert(auditEvents).values({
            actor: admin.email,
            action: "membership.set",
            targetType: "user",
            targetId: email,
            detail: { email, scope: parsed.scope, scopeId, role: parsed.role, previousRole: before, organizationId: parsed.scope === "organization" ? scopeId : organizationIds[0] },
          });
          granted += 1;
        }
      }
    });
    revalidatePath("/admin");
    return { granted, unchanged: emails.length * targets.length - granted };
  });
}

export async function removeMembershipAction(id: number) {
  return run("removeMembershipAction", async () => {
    const admin = await requireManager();
    id = z.number().int().min(1).max(2_147_483_647).parse(id);
    const removed = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(memberships).where(eq(memberships.id, id));
      if (!current) return null;
      const organizationId = current.organizationId ?? (current.projectId ? await organizationOfProject(current.projectId) : null);
      if (!canManageOrganization(admin.isAdmin, admin.managedOrgIds, organizationId)) throw new ForbiddenError();
      checkNotSelf(admin, current.userEmail);
      await tx.delete(memberships).where(eq(memberships.id, id));
      return { ...current, organizationId };
    });
    if (removed) {
      await db.insert(auditEvents).values({ actor: admin.email, action: "membership.remove", targetType: "user", targetId: removed.userEmail, detail: { ...removed } });
    }
    revalidatePath("/admin");
  });
}

export async function deleteUserAction(email: string) {
  return run("deleteUserAction", async () => {
    const admin = await requireAdmin();
    const target = z.string().trim().toLowerCase().email().parse(email);
    if (target === admin.email) throw new Error("不能刪除自己的帳號");
    await db.transaction(async (tx) => {
      const [removed] = await tx.delete(users).where(eq(users.email, target)).returning();
      if (!removed) throw new Error("帳號不存在");
      await tx.insert(auditEvents).values({ actor: admin.email, action: "user.delete", targetType: "user", targetId: target });
    });
    revalidatePath("/admin");
  });
}

export async function setAdminAction(email: string, isAdmin: boolean) {
  return run("setAdminAction", async () => {
    const admin = await requireAdmin();
    const target = z.string().trim().toLowerCase().email().parse(email);
    if (target === admin.email && !isAdmin) throw new Error("不能移除自己的管理員身分");
    await db.update(users).set({ isAdmin }).where(eq(users.email, target));
    await db.insert(auditEvents).values({ actor: admin.email, action: isAdmin ? "admin.grant" : "admin.revoke", targetType: "user", targetId: target });
    revalidatePath("/admin");
  });
}

export async function setSecretAction(input: { name: string; value: string; description: string; organizationId?: string | null }) {
  return run("setSecretAction", async () => {
    const admin = await requireManager();
    const parsed = z
      .object({
        name: z.string().regex(/^[A-Za-z0-9_.-]+$/, "只能用英數字、底線、點、減號"),
        value: z.string().min(1),
        description: z.string().max(500),
        organizationId: z.string().nullish(),
      })
      .parse(input);
    const values = { ciphertext: encryptSecret(parsed.value), description: parsed.description, updatedBy: admin.email, updatedAt: new Date() };
    const owner = await db.transaction(async (tx) => {
      const [existing] = await tx.select({ organizationId: secrets.organizationId }).from(secrets).where(eq(secrets.name, parsed.name)).for("update");
      if (existing) {
        // An existing secret keeps its owner; only someone who may manage it may change its value.
        if (!canManageSecret(admin.isAdmin, admin.managedOrgIds, existing.organizationId)) throw new Error("這個憑證名稱已被使用");
        // The form's organization would otherwise be silently ignored for a secret that already has an owner.
        if (parsed.organizationId && parsed.organizationId !== existing.organizationId) throw new Error("這個憑證已屬於其他組織，不能更改所屬組織");
        await tx.update(secrets).set(values).where(eq(secrets.name, parsed.name));
        return existing.organizationId;
      }
      const created = newSecretOwner(admin.isAdmin, admin.managedOrgIds, parsed.organizationId);
      if (!created.ok) throw new Error("請選擇你管理的組織");
      await tx.insert(secrets).values({ name: parsed.name, organizationId: created.owner, ...values });
      return created.owner;
    });
    await db.insert(auditEvents).values({ actor: admin.email, action: "secret.set", targetType: "secret", targetId: parsed.name, detail: { organizationId: owner } });
    revalidatePath("/admin");
  });
}

export async function deleteSecretAction(name: string) {
  return run("deleteSecretAction", async () => {
    const admin = await requireManager();
    name = z.string().min(1).max(200).parse(name);
    const owner = await db.transaction(async (tx) => {
      const [existing] = await tx.select({ organizationId: secrets.organizationId }).from(secrets).where(eq(secrets.name, name)).for("update");
      if (!existing) return null;
      if (!canManageSecret(admin.isAdmin, admin.managedOrgIds, existing.organizationId)) throw new ForbiddenError();
      await tx.delete(secrets).where(and(eq(secrets.name, name)));
      return existing.organizationId;
    });
    await db.insert(auditEvents).values({ actor: admin.email, action: "secret.delete", targetType: "secret", targetId: name, detail: { organizationId: owner } });
    revalidatePath("/admin");
  });
}

export async function setSecretGrantAction(name: string, input: SecretGrant, enabled: boolean) {
  return run("setSecretGrantAction", async () => {
    const admin = await requireManager();
    name = z.string().min(1).max(200).parse(name);
    const grant = z.strictObject({
      projectId: z.string().min(1),
      serverUrl: z.string().trim().transform((value) => mcpServerUrl(value))
        .refine((value) => value !== null, "請輸入完整的 HTTPS MCP 伺服器網址"),
      field: z.string().trim().toLowerCase().refine(validMcpCredentialField, "請輸入 authorization 或 headers.名稱"),
    }).parse(input);
    const matches = (current: SecretGrant) => current.projectId === grant.projectId &&
      current.serverUrl === grant.serverUrl && current.field === grant.field;
    await db.transaction(async (tx) => {
      const [secret] = await tx.select({ grants: secrets.grants, organizationId: secrets.organizationId }).from(secrets).where(eq(secrets.name, name)).for("update");
      if (!secret) throw new Error("找不到憑證");
      if (!canManageSecret(admin.isAdmin, admin.managedOrgIds, secret.organizationId)) throw new ForbiddenError();
      if (enabled && !canGrantSecret(admin.isAdmin, admin.managedOrgIds, secret.organizationId, await organizationOfProject(grant.projectId))) throw new ForbiddenError();
      if (enabled) {
        const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, grant.projectId));
        if (!project) throw new Error("專案不存在");
      }
      const retained = secret.grants.filter((current) => !matches(current));
      const grants = enabled ? [...retained, grant] : retained;
      await tx.update(secrets).set({ grants, updatedBy: admin.email, updatedAt: new Date() }).where(eq(secrets.name, name));
      await tx.insert(auditEvents).values({
        actor: admin.email,
        action: enabled ? "secret.grant" : "secret.revoke",
        targetType: "secret",
        targetId: name,
        detail: { ...grant, organizationId: secret.organizationId },
      });
    });
    revalidatePath("/admin");
  });
}

/** Creates an announcement, or replaces the text of the one whose id is submitted. */
export async function saveAnnouncementAction(input: unknown) {
  return run("saveAnnouncementAction", async () => {
    const admin = await requireAdmin();
    const { id, title, body, banner } = parseAnnouncement(input);
    await db.transaction(async (tx) => {
      let savedId: number;
      if (id === undefined) {
        [{ id: savedId }] = await tx.insert(announcements).values({ title, body, banner, updatedBy: admin.email }).returning({ id: announcements.id });
      } else {
        // Locked, so two administrators saving the same announcement take turns instead of mixing their fields.
        const [existing] = await tx
          .select({ title: announcements.title, body: announcements.body })
          .from(announcements)
          .where(eq(announcements.id, id))
          .for("update");
        if (!existing) throw new Error("找不到這則公告");
        // Saving without changing a word, or only switching the banner, is not news: it must not light everyone's dot.
        const wordsChanged = !sameText(existing.title, title) || !sameText(existing.body, body);
        await tx
          .update(announcements)
          .set(wordsChanged ? { title, body, banner, updatedBy: admin.email, updatedAt: sql`now()` } : { banner })
          .where(eq(announcements.id, id));
        savedId = id;
      }
      await tx.insert(auditEvents).values({
        actor: admin.email,
        action: id === undefined ? "announcement.create" : "announcement.update",
        targetType: "announcement",
        targetId: String(savedId),
        detail: { title: title["zh-Hant"] },
      });
    });
    revalidatePath("/", "layout");
  });
}

/**
 * Records that the signed-in person has seen announcements up to `through`, the newest change on the page they were shown.
 * Never moves backwards and never past now, so an announcement published while the page was open stays unread.
 */
export async function markAnnouncementsSeenAction(through: unknown) {
  return run("markAnnouncementsSeenAction", async () => {
    const user = await requireUser();
    const at = new Date(z.iso.datetime().parse(through));
    const next = sql`greatest(coalesce(${users.announcementsSeenAt}, 'epoch'::timestamptz), least(${at.toISOString()}::timestamptz, now()))`;
    // Touches the row, and refreshes every page, only when the time really moves.
    const moved = await db
      .update(users)
      .set({ announcementsSeenAt: next })
      .where(and(eq(users.email, user.email), sql`${users.announcementsSeenAt} is distinct from ${next}`))
      .returning({ email: users.email });
    if (moved.length) revalidatePath("/", "layout");
  });
}

export async function deleteAnnouncementAction(id: unknown) {
  return run("deleteAnnouncementAction", async () => {
    const admin = await requireAdmin();
    const announcementId = z.number().int().positive().max(maxAnnouncementId).parse(id);
    await db.transaction(async (tx) => {
      const removed = await tx.delete(announcements).where(eq(announcements.id, announcementId)).returning({ title: announcements.title });
      if (!removed.length) throw new Error("找不到這則公告");
      await tx.insert(auditEvents).values({
        actor: admin.email,
        action: "announcement.delete",
        targetType: "announcement",
        targetId: String(announcementId),
        detail: { title: removed[0].title["zh-Hant"] ?? null },
      });
    });
    revalidatePath("/", "layout");
  });
}

/** Replaces the editor's model dropdown with the submitted list, in the submitted order. */
/** Reads OpenAI's current prices for the given models. Nothing is saved: the administrator reviews and saves. */
export async function fetchModelPricesAction(models: unknown) {
  return run("fetchModelPricesAction", async () => {
    await requireAdmin();
    const list = z.array(z.string().trim().min(1).max(200)).max(maxModelPresets).parse(models);
    const response = await fetch(PRICING_SOURCE_URL, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
    if (!response.ok) throw new Error(`價格頁回應 ${response.status}`);
    const text = await response.text();
    if (text.length > 2_000_000) throw new Error("價格頁內容過大");
    return { ...parseStandardPrices(text, list), asOf: new Date().toISOString().slice(0, 10) };
  });
}

export async function saveModelPresetsAction(input: unknown) {
  return run("saveModelPresetsAction", async () => {
    const admin = await requireAdmin();
    const list = parseModelPresets(input);
    await db.transaction(async (tx) => {
      // Without this, two saves racing under READ COMMITTED each delete only the rows they can see and insert on top of each other.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('model_presets'))`);
      await tx.delete(modelPresets);
      if (list.length) {
        await tx.insert(modelPresets).values(list.map((p, position) => ({ ...p, position, updatedBy: admin.email })));
      }
      await tx.insert(auditEvents).values({ actor: admin.email, action: "model_presets.set", targetType: "model_presets", targetId: "-", detail: { presets: list } });
    });
    revalidatePath("/admin");
  });
}
