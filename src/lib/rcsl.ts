import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, organizations, projects } from "@/db/schema";
import { env } from "./env";
import { logEvent, shortMessage } from "./request-log";
import { candidates, fetchRegistry, isProjectKey, keysOfProject, missingOrganizations, projectIdOfKey, type Candidate } from "./rcsl-registry";

/**
 * Studio owns its organizations and projects. The RCSL registry only supplies what an administrator can
 * add (docs/design.md, Data model); nothing here deactivates a row. Names are taken from the registry on
 * purpose: agent.rcsl.online and Logs both find a project by those names.
 */
export type RegistryDirectory = { candidates: Candidate[]; organizations: string[]; unavailable: boolean };

export async function registryDirectory(): Promise<RegistryDirectory> {
  try {
    const [registry, orgRows, projectRows] = await Promise.all([
      fetchRegistry(env.rcslApi, env.rcslAuthorization),
      db.select({ id: organizations.id, name: organizations.name }).from(organizations),
      db.select({ organizationId: projects.organizationId, name: projects.name, active: projects.active }).from(projects),
    ]);
    return { candidates: candidates(registry, orgRows, projectRows), organizations: missingOrganizations(registry, orgRows), unavailable: false };
  } catch (error) {
    logEvent("registry_unavailable", { message: shortMessage(error) });
    return { candidates: [], organizations: [], unavailable: true };
  }
}

export type AddedProject = { id: string; name: string; status: "created" | "exists" | "reactivated" };

/**
 * Adds a registry project to an organization, learning its OpenAI project id from its own key. A project
 * Studio already has changes nothing, except that an inactive one is made active again.
 */
export async function addProjectFromRegistry(input: { organizationId: string; registryOrganization: string; registryProject: string }, actor: string): Promise<AddedProject> {
  const [organization] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, input.organizationId));
  if (!organization) throw new Error("組織不存在");
  const registryKeys = keysOfProject(await fetchRegistry(env.rcslApi, env.rcslAuthorization), input.registryOrganization, input.registryProject);
  if (!registryKeys.length) throw new Error("登錄表沒有這個專案");
  const keys = registryKeys.filter(isProjectKey);
  if (!keys.length) throw new Error("此專案的 key 不是專案金鑰，無法查出專案 ID");
  let id: string | null = null;
  for (const key of keys) {
    id = await projectIdOfKey(key);
    if (id) break;
  }
  if (!id) throw new Error("無法從登錄表的 key 取得 OpenAI 專案 ID，請確認 key 仍有效");
  const projectId = id;

  return db.transaction(async (tx) => {
    const record = (action: string, name: string) => tx.insert(auditEvents).values({
      actor,
      action,
      targetType: "project",
      targetId: projectId,
      detail: { organizationId: input.organizationId, name, source: "rcsl-registry", registry: `${input.registryOrganization} / ${input.registryProject}` },
    });
    const inserted = await tx
      .insert(projects)
      .values({ id: projectId, organizationId: input.organizationId, name: input.registryProject })
      .onConflictDoNothing()
      .returning({ id: projects.id, name: projects.name });
    if (inserted[0]) {
      await record("project.add", inserted[0].name);
      return { ...inserted[0], status: "created" as const };
    }
    const [existing] = await tx.select().from(projects).where(eq(projects.id, projectId));
    if (existing.organizationId !== input.organizationId) throw new Error("此專案已存在於另一個組織");
    if (existing.active) return { id: projectId, name: existing.name, status: "exists" as const };
    await tx.update(projects).set({ active: true }).where(eq(projects.id, projectId));
    await record("project.reactivate", existing.name);
    return { id: projectId, name: existing.name, status: "reactivated" as const };
  });
}

/** The name must be one the registry uses, so it matches what agent.rcsl.online and Logs call the organization. */
export async function addOrganization(input: { id: string; name: string }, actor: string) {
  const registry = await fetchRegistry(env.rcslApi, env.rcslAuthorization);
  if (!registry.some((entry) => entry.organization === input.name)) throw new Error("登錄表沒有這個組織");
  await db.transaction(async (tx) => {
    const inserted = await tx.insert(organizations).values(input).onConflictDoNothing().returning({ id: organizations.id });
    if (!inserted.length) throw new Error("組織已存在");
    await tx.insert(auditEvents).values({ actor, action: "organization.add", targetType: "organization", targetId: input.id, detail: { name: input.name, source: "rcsl-registry" } });
  });
}
