import "server-only";
import { ProviderError, provider, rejected, send, type ToolFileAccess } from "./openai-tool-files";
import { maxSkillZipBytes } from "./skill-package";
import { toolSkillId } from "./tool-skills";

export type ProjectSkill = {
  id: string;
  name: string;
  description: string;
  defaultVersion: string;
  latestVersion: string;
  createdAt: number | null;
};

export type SkillVersion = { version: string; name: string; description: string; createdAt: number | null };

export const skillVersionPattern = /^[0-9]{1,9}$/;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const seconds = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const encoded = (id: string) => encodeURIComponent(id);

function readSkill(item: unknown): ProjectSkill | null {
  const skill = item as { id?: unknown; name?: unknown; description?: unknown; default_version?: unknown; latest_version?: unknown; created_at?: unknown };
  if (typeof skill?.id !== "string" || !toolSkillId.test(skill.id)) return null;
  return {
    id: skill.id,
    name: text(skill.name) || skill.id,
    description: text(skill.description),
    defaultVersion: text(skill.default_version),
    latestVersion: text(skill.latest_version),
    createdAt: seconds(skill.created_at),
  };
}

function readVersion(item: unknown): SkillVersion | null {
  const version = item as { version?: unknown; name?: unknown; description?: unknown; created_at?: unknown };
  const number = typeof version?.version === "number" ? String(version.version) : text(version?.version);
  if (!skillVersionPattern.test(number)) return null;
  return { version: number, name: text(version.name), description: text(version.description), createdAt: seconds(version.created_at) };
}

type Page = { data?: unknown; has_more?: unknown; last_id?: unknown };

/** Follows a cursor listing. Capped so a runaway listing cannot stall the editor. */
async function listAll<T>(access: ToolFileAccess, path: string, read: (item: unknown) => T | null, order: "asc" | "desc") {
  const items: T[] = [];
  let after: string | undefined;
  for (let page = 0; page < 5; page += 1) {
    const query = new URLSearchParams({ limit: "100", order, ...(after ? { after } : {}) });
    const response = await provider(access, `${path}?${query}`);
    const body = await response.json() as Page;
    for (const item of Array.isArray(body.data) ? body.data : []) {
      const parsed = read(item);
      if (parsed) items.push(parsed);
    }
    if (body.has_more !== true || typeof body.last_id !== "string") break;
    after = body.last_id;
  }
  return items;
}

export const listProjectSkills = (access: ToolFileAccess) => listAll(access, "skills", readSkill, "desc");

export const listSkillVersions = (access: ToolFileAccess, skillId: string) =>
  listAll(access, `skills/${encoded(skillId)}/versions`, readVersion, "desc");

export async function getSkill(access: ToolFileAccess, skillId: string) {
  const skill = readSkill(await (await provider(access, `skills/${encoded(skillId)}`)).json());
  if (!skill) throw new Error("OpenAI returned an invalid skill");
  return skill;
}

const uploadSignal = () => AbortSignal.timeout(90_000);

function zipPart(bytes: Uint8Array, filename: string) {
  const body = new FormData();
  body.set("files", new File([bytes as BlobPart], filename, { type: "application/zip" }));
  return body;
}

/**
 * A new version is not always readable at once, and attaching it before it is would fail at run time.
 * Returns false if it still was not there after the wait or the check itself failed; the upload itself
 * stands either way, so only a project mismatch is raised.
 */
export async function waitForVersion(access: ToolFileAccess, skillId: string, version: string, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      await provider(access, `skills/${encoded(skillId)}/versions/${encoded(version)}`);
      return true;
    } catch (error) {
      if (!(error instanceof ProviderError)) return false;
      if (error.code === "project_mismatch") throw error;
      if (error.status !== 404) return false;
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }
  return false;
}

export async function createSkill(access: ToolFileAccess, bytes: Uint8Array, filename: string) {
  const response = await provider(access, "skills", { method: "POST", body: zipPart(bytes, filename), signal: uploadSignal() });
  const skill = readSkill(await response.json());
  if (!skill) throw new Error("OpenAI returned an invalid skill");
  const ready = skill.defaultVersion ? await waitForVersion(access, skill.id, skill.defaultVersion) : false;
  return { skill, ready };
}

export async function createSkillVersion(access: ToolFileAccess, skillId: string, bytes: Uint8Array, filename: string, makeDefault: boolean) {
  const response = await provider(access, `skills/${encoded(skillId)}/versions`, { method: "POST", body: zipPart(bytes, filename), signal: uploadSignal() });
  const created = readVersion(await response.json());
  if (!created) throw new Error("OpenAI returned an invalid skill version");
  const ready = await waitForVersion(access, skillId, created.version);
  // Switching the default is a separate, documented call, made only once the version can be read.
  const madeDefault = makeDefault && ready
    && await setDefaultVersion(access, skillId, created.version).then(() => true, (error: unknown) => {
      if (error instanceof ProviderError && error.code === "project_mismatch") throw error;
      return false;
    });
  return { version: created, ready, madeDefault };
}

export async function setDefaultVersion(access: ToolFileAccess, skillId: string, version: string) {
  const response = await provider(access, `skills/${encoded(skillId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ default_version: version }),
  });
  const skill = readSkill(await response.json());
  if (!skill) throw new Error("OpenAI returned an invalid skill");
  return skill;
}

export async function deleteSkill(access: ToolFileAccess, skillId: string) {
  await provider(access, `skills/${encoded(skillId)}`, { method: "DELETE" });
}

export async function deleteSkillVersion(access: ToolFileAccess, skillId: string, version: string) {
  await provider(access, `skills/${encoded(skillId)}/versions/${encoded(version)}`, { method: "DELETE" });
}

/**
 * The archive of one version (the default one when none is given). Ownership is proved by a project-checked metadata
 * call first: a download may be served from storage that does not echo the project header.
 */
export async function skillArchive(access: ToolFileAccess, skillId: string, version?: string) {
  if (version) await provider(access, `skills/${encoded(skillId)}/versions/${encoded(version)}`);
  else await getSkill(access, skillId);
  const path = version ? `skills/${encoded(skillId)}/versions/${encoded(version)}/content` : `skills/${encoded(skillId)}/content`;
  const response = await send(access, path, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw await rejected(response);
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxSkillZipBytes) {
    await response.body?.cancel();
    throw new Error("The skill archive is larger than the documented limit");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxSkillZipBytes) throw new Error("The skill archive is larger than the documented limit");
  return bytes;
}
