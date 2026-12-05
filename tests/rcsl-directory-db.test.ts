// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties audit_events, memberships, projects and organizations, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;
const ORG = "org-auece";
const OTHER_ORG = "org-other";
const REGISTRY_ORG = "AUECE_Asia_University_Early_Childhood_Education";
const NEW_PROJECT = "115-1 AI教學代理人結合機器人教學應用工作坊";

// The registry stores each key with one extra character inserted before its last five.
const stored = (key: string) => key.slice(0, -5) + "X" + key.slice(-5);
const KEY_A = "sk-proj-aaaaaaaaaaaaaaaa11111";
const KEY_B = "sk-proj-bbbbbbbbbbbbbbbb22222";
const USER_KEY = "sk-abcdefghijklmnopqrstuvwx33333";

describe.skipIf(!url)("adding organizations and projects from the RCSL registry", () => {
  type Lib = typeof import("../src/lib/rcsl");
  let lib: Lib;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  // What the stubbed registry lists and what the stubbed OpenAI answers per key.
  let registry: { name: string; project: { name: string; api_key: string }[] }[];
  let openai: Record<string, { status: number; project?: string }>;
  let registryStatus: number;
  let openaiCalls: string[];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.RCSL_API = "http://rcsl.test";
    process.env.RCSL_AUTHORIZATION = "Basic test";
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/rcsl");
  });

  beforeEach(async () => {
    await sql("truncate audit_events, memberships, projects, organizations restart identity cascade");
    await sql("insert into organizations (id, name) values ($1, $2), ($3, 'Other Lab')", [ORG, REGISTRY_ORG, OTHER_ORG]);
    registry = [{ name: REGISTRY_ORG, project: [{ name: NEW_PROJECT, api_key: stored(KEY_A) }, { name: "114學習科學A", api_key: stored(KEY_B) }] }];
    openai = { [KEY_A]: { status: 200, project: "proj_new" }, [KEY_B]: { status: 200, project: "proj_known" } };
    registryStatus = 200;
    openaiCalls = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      if (target.startsWith("http://rcsl.test/openai")) {
        return registryStatus === 200 ? Response.json({ data: { organization: registry } }) : new Response("down", { status: registryStatus });
      }
      const key = String((init?.headers as Record<string, string>).Authorization).replace("Bearer ", "");
      openaiCalls.push(key);
      const answer = openai[key] ?? { status: 401 };
      return new Response(null, { status: answer.status, headers: answer.project ? { "openai-project": answer.project } : {} });
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await end();
  });

  const projectRows = async () => (await sql("select id, organization_id, name, active from projects order by id")).rows;
  const audits = async () => (await sql("select actor, action, target_type, target_id, detail from audit_events order by id")).rows;
  const add = (over: Partial<Parameters<Lib["addProjectFromRegistry"]>[0]> = {}) =>
    lib.addProjectFromRegistry({ organizationId: ORG, registryOrganization: REGISTRY_ORG, registryProject: NEW_PROJECT, ...over }, "admin@example.com");

  it("adds a project with the id OpenAI names for its key and the registry's name, and records who did it", async () => {
    expect(await add()).toEqual({ id: "proj_new", name: NEW_PROJECT, status: "created" });
    expect(await projectRows()).toEqual([{ id: "proj_new", organization_id: ORG, name: NEW_PROJECT, active: true }]);
    expect(await audits()).toEqual([
      expect.objectContaining({ actor: "admin@example.com", action: "project.add", target_type: "project", target_id: "proj_new", detail: expect.objectContaining({ organizationId: ORG, name: NEW_PROJECT }) }),
    ]);
  });

  it("refuses an organization Studio does not have, without asking OpenAI or writing anything", async () => {
    await expect(add({ organizationId: "org-missing" })).rejects.toThrow("組織不存在");
    expect(openaiCalls).toEqual([]);
    expect(await projectRows()).toEqual([]);
    expect(await audits()).toEqual([]);
  });

  it("changes nothing when the project is already there", async () => {
    await add();
    await sql("update projects set name = 'Renamed here' where id = 'proj_new'");
    expect(await add()).toEqual({ id: "proj_new", name: "Renamed here", status: "exists" });
    expect(await projectRows()).toEqual([{ id: "proj_new", organization_id: ORG, name: "Renamed here", active: true }]);
    expect((await audits()).map((a) => a.action)).toEqual(["project.add"]);
  });

  it("recognises an existing project by its OpenAI id even when the registry name differs", async () => {
    await sql("insert into projects (id, organization_id, name) values ('proj_known', $1, '114 學習科學A')", [ORG]);
    expect(await add({ registryProject: "114學習科學A" })).toMatchObject({ id: "proj_known", name: "114 學習科學A", status: "exists" });
    expect(await projectRows()).toHaveLength(1);
  });

  it("does not move a project that belongs to another organization", async () => {
    await sql("insert into projects (id, organization_id, name) values ('proj_new', $1, 'Elsewhere')", [OTHER_ORG]);
    await expect(add()).rejects.toThrow("此專案已存在於另一個組織");
    expect(await projectRows()).toEqual([{ id: "proj_new", organization_id: OTHER_ORG, name: "Elsewhere", active: true }]);
    expect(await audits()).toEqual([]);
  });

  it("brings an inactive project back and records that it did", async () => {
    await sql("insert into projects (id, organization_id, name, active) values ('proj_new', $1, 'Old name', false)", [ORG]);
    expect(await add()).toEqual({ id: "proj_new", name: "Old name", status: "reactivated" });
    expect(await projectRows()).toEqual([{ id: "proj_new", organization_id: ORG, name: "Old name", active: true }]);
    expect((await audits()).map((a) => a.action)).toEqual(["project.reactivate"]);
  });

  it("falls back to the next key when the first is rejected", async () => {
    registry[0].project = [{ name: NEW_PROJECT, api_key: stored(KEY_B) }, { name: NEW_PROJECT, api_key: stored(KEY_A) }];
    openai[KEY_B] = { status: 401 };
    expect(await add()).toMatchObject({ id: "proj_new", status: "created" });
    expect(openaiCalls).toContain(KEY_A);
  });

  it("fails without writing when no key works, and the error never carries a key", async () => {
    openai = {};
    const error = await add().catch((e: Error) => e);
    expect((error as Error).message).toContain("無法從登錄表的 key 取得 OpenAI 專案 ID");
    expect((error as Error).message).not.toContain(KEY_A);
    expect(await projectRows()).toEqual([]);
    expect(await audits()).toEqual([]);
  });

  it("does not trust a user-level key to name a project, and does not even send it", async () => {
    registry[0].project = [{ name: NEW_PROJECT, api_key: stored(USER_KEY) }];
    openai[USER_KEY] = { status: 200, project: "proj_users_default" };
    await expect(add()).rejects.toThrow("不是專案金鑰");
    expect(openaiCalls).toEqual([]);
    expect(await projectRows()).toEqual([]);
  });

  it("reports a project the registry does not list", async () => {
    await expect(add({ registryProject: "No such project" })).rejects.toThrow("登錄表沒有這個專案");
    expect(openaiCalls).toEqual([]);
  });

  it("adds an organization under a registry name and records it", async () => {
    registry.push({ name: "Brand New Lab", project: [{ name: "P", api_key: stored(KEY_A) }] });
    await lib.addOrganization({ id: "org-brandnew", name: "Brand New Lab" }, "admin@example.com");
    expect((await sql("select id, name, active from organizations where id = 'org-brandnew'")).rows).toEqual([{ id: "org-brandnew", name: "Brand New Lab", active: true }]);
    expect((await audits()).map((a) => [a.action, a.target_id])).toEqual([["organization.add", "org-brandnew"]]);
  });

  it("does not add an organization name the registry does not use", async () => {
    await expect(lib.addOrganization({ id: "org-typo", name: "Brand-New Lab" }, "admin@example.com")).rejects.toThrow("登錄表沒有這個組織");
    expect((await sql("select id from organizations where id = 'org-typo'")).rows).toEqual([]);
  });

  it("does not overwrite an organization that exists, nor leave an audit line for it", async () => {
    await expect(lib.addOrganization({ id: ORG, name: REGISTRY_ORG }, "admin@example.com")).rejects.toThrow("組織已存在");
    expect((await sql("select name from organizations where id = $1", [ORG])).rows).toEqual([{ name: REGISTRY_ORG }]);
    expect(await audits()).toEqual([]);
  });

  it("lists what can be added, and hides what is already there", async () => {
    await add();
    const directory = await lib.registryDirectory();
    expect(directory.unavailable).toBe(false);
    expect(directory.candidates.map((c) => c.project)).toEqual(["114學習科學A"]);
    expect(directory.candidates[0].suggestedOrganizationId).toBe(ORG);
    expect(JSON.stringify(directory)).not.toContain("sk-");
  });

  it("serves the active projects of active organizations in the RCSL summary shape, leaving out an organization with none", async () => {
    await sql("insert into projects (id, organization_id, name, active) values ('proj_b', $1, 'B project', true), ('proj_a', $1, 'A project', true), ('proj_off', $1, 'Off', false)", [ORG]);
    await sql("insert into organizations (id, name, active) values ('org-off', 'Closed Lab', false)");
    await sql("insert into projects (id, organization_id, name) values ('proj_closed', 'org-off', 'In a closed org')");
    const { readDirectory } = await import("../src/lib/runtime-directory");
    expect(await readDirectory()).toEqual([
      { organization_title: REGISTRY_ORG, organization_id: ORG, projects: [{ project_title: "A project", project_id: "proj_a" }, { project_title: "B project", project_id: "proj_b" }] },
    ]);
  });

  it("reports an unreachable registry instead of throwing", async () => {
    registryStatus = 502;
    expect(await lib.registryDirectory()).toEqual({ candidates: [], organizations: [], unavailable: true });
  });
});
