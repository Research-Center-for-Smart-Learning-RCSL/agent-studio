// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties audit_events, project_keys, memberships, projects and organizations, so never point it at real data.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The real module pulls in the sign-in setup; the library only needs the error class it throws.
vi.mock("../src/lib/authz", () => ({ ForbiddenError: class ForbiddenError extends Error {} }));

const url = process.env.TEST_DATABASE_URL;
const sha = (key: string) => createHash("sha256").update(key).digest("hex");
// The registry stores each key with one extra character inserted before its last five.
const stored = (key: string) => key.slice(0, -5) + "X" + key.slice(-5);

const KEY_A1 = "sk-proj-aaaaaaaaaaaaaaaa11111";
const KEY_A2 = "sk-proj-bbbbbbbbbbbbbbbb22222";
const KEY_B1 = "sk-proj-cccccccccccccccc33333";
const KEY_NEW = "sk-proj-dddddddddddddddd44444";
const KEY_USER = "sk-abcdefghijklmnopqrstuvwx55555";
const KEY_ODD = "sk-chinese-eeeeeeeeeeeeeeee66666";
const KEY_REFUSED = "sk-proj-gggggggggggggggg88888";
const KEY_TWO = "sk-proj-hhhhhhhhhhhhhhhh99999";
const KEY_X1 = "sk-proj-iiiiiiiiiiiiiiii00001";
const KEY_X2 = "sk-proj-jjjjjjjjjjjjjjjj00002";
const KEY_X3 = "sk-proj-kkkkkkkkkkkkkkkk00003";
const ALL_KEYS = [KEY_A1, KEY_A2, KEY_B1, KEY_NEW, KEY_USER, KEY_ODD, KEY_REFUSED, KEY_TWO, KEY_X1, KEY_X2, KEY_X3];

describe.skipIf(!url)("project keys held by Studio", () => {
  type Lib = typeof import("../src/lib/project-keys");
  let lib: Lib;
  let ForbiddenError: new () => Error;
  let decryptSecret: (sealed: string) => string;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const admin = { email: "admin@example.com", isAdmin: true, managedOrgIds: new Set<string>() };
  const managerA = { email: "manager-a@example.com", isAdmin: false, managedOrgIds: new Set(["org-a"]) };
  const managerB = { email: "manager-b@example.com", isAdmin: false, managedOrgIds: new Set(["org-b"]) };
  const nobody = { email: "nobody@example.com", isAdmin: false, managedOrgIds: new Set<string>() };

  // What the stubbed OpenAI answers per key (`organization` is the one the key really belongs to, which a request naming
  // another is refused with), what the stubbed registry lists, and which keys were sent to OpenAI.
  let openai: Record<string, { status: number; project?: string; organization?: string }>;
  let registry: { name: string; project: { name: string; api_key: string }[] }[];
  let registryStatusCode: number;
  let openaiCalls: string[];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.RCSL_API = "http://rcsl.test";
    process.env.RCSL_AUTHORIZATION = "Basic test";
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/project-keys");
    ({ ForbiddenError } = (await import("../src/lib/authz")) as unknown as { ForbiddenError: new () => Error });
    ({ decryptSecret } = await import("../src/lib/secrets"));
  });

  beforeEach(async () => {
    await sql("truncate audit_events, project_keys, memberships, projects, organizations restart identity cascade");
    await sql("insert into organizations (id, name) values ('org-a', 'Lab A'), ('org-b', 'Lab B')");
    await sql("insert into projects (id, organization_id, name) values ('proj_a1', 'org-a', 'A One'), ('proj_a2', 'org-a', 'A Two'), ('proj_b1', 'org-b', 'B One')");
    openai = {
      [KEY_A1]: { status: 200, project: "proj_a1" },
      [KEY_A2]: { status: 200, project: "proj_a2" },
      [KEY_B1]: { status: 200, project: "proj_b1" },
      [KEY_NEW]: { status: 200, project: "proj_new" },
    };
    registry = [];
    registryStatusCode = 200;
    openaiCalls = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("http://rcsl.test/openai")) {
        return registryStatusCode === 200 ? Response.json({ data: { organization: registry } }) : new Response("down", { status: registryStatusCode });
      }
      const key = String((init?.headers as Record<string, string>).Authorization).replace("Bearer ", "");
      openaiCalls.push(key);
      const answer = openai[key] ?? { status: 401 };
      const named = (init?.headers as Record<string, string>)["OpenAI-Organization"];
      if (named && answer.organization && named !== answer.organization) return new Response(null, { status: 401 });
      return new Response(null, { status: answer.status, headers: answer.project ? { "openai-project": answer.project } : {} });
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await end();
  });

  const keyRows = async () => (await sql("select id, project_id, ciphertext, fingerprint, last_four, created_by, verified_at, revoked_at, revoked_by from project_keys order by id")).rows;
  const audits = async () => (await sql("select actor, action, target_type, target_id, detail from audit_events order by id")).rows;
  const everythingStored = async () => JSON.stringify([await audits(), (await keyRows()).map((row) => ({ ...row, ciphertext: undefined }))]);
  const add = (key: string, projectId = "proj_a1", actor = admin) => lib.addProjectKey({ key, target: { projectId } }, actor);
  const expectNoKey = (text: string) => { for (const key of ALL_KEYS) expect(text).not.toContain(key); };

  describe("adding a key", () => {
    it("stores it sealed with its fingerprint and last four characters, and audits who added it", async () => {
      expect(await add(KEY_A1)).toMatchObject({ status: "added", projectId: "proj_a1", projectName: "A One", lastFour: "1111", projectCreated: false });
      const [row] = await keyRows();
      expect(row).toMatchObject({ project_id: "proj_a1", fingerprint: sha(KEY_A1), last_four: "1111", created_by: admin.email, revoked_at: null });
      expect(String(row.ciphertext)).not.toContain(KEY_A1);
      expect(decryptSecret(String(row.ciphertext))).toBe(KEY_A1);
      expect(row.verified_at).not.toBeNull();
      expect(await audits()).toEqual([
        expect.objectContaining({
          actor: admin.email,
          action: "project_key.add",
          target_type: "project_key",
          target_id: String(row.id),
          detail: { projectId: "proj_a1", organizationId: "org-a", lastFour: "1111", fingerprint: sha(KEY_A1).slice(0, 8), source: "manual" },
        }),
      ]);
      expectNoKey(await everythingStored());
    });

    it("lets a manager add a key to a project of their own organization", async () => {
      expect(await add(KEY_A1, "proj_a1", managerA)).toMatchObject({ status: "added" });
      expect((await audits())[0]).toMatchObject({ actor: managerA.email });
    });

    it("refuses a manager of another organization, and someone who manages nothing, before asking OpenAI", async () => {
      await expect(add(KEY_A1, "proj_a1", managerB)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(add(KEY_A1, "proj_a1", nobody)).rejects.toBeInstanceOf(ForbiddenError);
      expect(openaiCalls).toEqual([]);
      expect(await keyRows()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it("lets only an administrator create the project from a key, with the id OpenAI reports and the name given", async () => {
      const target = { organizationId: "org-a", projectName: "Brand New" };
      await expect(lib.addProjectKey({ key: KEY_NEW, target }, managerA)).rejects.toBeInstanceOf(ForbiddenError);
      expect(openaiCalls).toEqual([]);

      expect(await lib.addProjectKey({ key: KEY_NEW, target }, admin)).toMatchObject({ status: "added", projectId: "proj_new", projectName: "Brand New", projectCreated: true });
      expect((await sql("select id, organization_id, name, active from projects where id = 'proj_new'")).rows).toEqual([{ id: "proj_new", organization_id: "org-a", name: "Brand New", active: true }]);
      expect((await audits()).map((a) => a.action)).toEqual(["project.add", "project_key.add"]);
    });

    it("attaches a key to the project OpenAI names when Studio already holds it in that organization, and refuses another organization", async () => {
      expect(await lib.addProjectKey({ key: KEY_A1, target: { organizationId: "org-a", projectName: "Typed differently" } }, admin)).toMatchObject({ status: "added", projectId: "proj_a1", projectName: "A One", projectCreated: false });
      expect((await audits()).map((a) => a.action)).toEqual(["project_key.add"]);

      await expect(lib.addProjectKey({ key: KEY_B1, target: { organizationId: "org-a", projectName: "Moved" } }, admin)).rejects.toThrow("此專案已存在於另一個組織");
      expect((await keyRows()).map((r) => r.project_id)).toEqual(["proj_a1"]);
    });

    it("refuses an organization Studio does not have", async () => {
      await expect(lib.addProjectKey({ key: KEY_NEW, target: { organizationId: "org-missing", projectName: "X" } }, admin)).rejects.toThrow("組織不存在");
      expect(openaiCalls).toEqual([]);
    });

    it("refuses a key that is not a project key without sending it anywhere", async () => {
      await expect(add(KEY_USER)).rejects.toThrow("不是專案金鑰");
      await expect(add(KEY_ODD)).rejects.toThrow("不是專案金鑰");
      expect(openaiCalls).toEqual([]);
      expect(await keyRows()).toEqual([]);
    });

    it("stores nothing when OpenAI refuses the key, and the error never quotes it", async () => {
      openai = {};
      const error = await add(KEY_A1).catch((e: Error) => e);
      expect((error as Error).message).toContain("無法向 OpenAI 驗證");
      expectNoKey((error as Error).message);
      expect(await keyRows()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it("refuses a key that belongs to another OpenAI project than the one chosen", async () => {
      openai[KEY_A1] = { status: 200, project: "proj_b1" };
      const error = await add(KEY_A1, "proj_a1").catch((e: Error) => e);
      expect((error as Error).message).toContain("屬於另一個 OpenAI 專案");
      expectNoKey((error as Error).message);
      expect(await keyRows()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it("changes nothing when the key is already held", async () => {
      const first = await add(KEY_A1);
      expect(await add(KEY_A1)).toMatchObject({ status: "exists", id: first.id });
      expect(await keyRows()).toHaveLength(1);
      expect(await audits()).toHaveLength(1);
    });

    it("refuses a project that does not exist or is inactive", async () => {
      await expect(add(KEY_A1, "proj_missing")).rejects.toThrow("專案不存在");
      await sql("update projects set active = false where id = 'proj_a1'");
      await expect(add(KEY_A1)).rejects.toThrow("專案已停用");
      expect(await keyRows()).toEqual([]);
    });
  });

  describe("creating an organization with its first key", () => {
    const fresh = { id: "org-fresh", name: "Fresh Lab" };
    const target = (over: Partial<{ id: string; name: string }> = {}) => ({ newOrganization: { ...fresh, ...over }, projectName: "Fresh Project" });
    const counts = async () => ({
      organizations: Number((await sql("select count(*) from organizations")).rows[0].count),
      projects: Number((await sql("select count(*) from projects")).rows[0].count),
      keys: (await keyRows()).length,
      audits: (await audits()).length,
    });
    const untouched = { organizations: 2, projects: 3, keys: 0, audits: 0 };

    beforeEach(() => {
      // The key really belongs to org-fresh, so OpenAI refuses it when it is sent with another identifier.
      openai[KEY_NEW] = { status: 200, project: "proj_new", organization: "org-fresh" };
    });

    it("creates the organization, the project and the key together, and audits each", async () => {
      expect(await lib.addProjectKey({ key: KEY_NEW, target: target() }, admin)).toMatchObject({ status: "added", projectId: "proj_new", projectName: "Fresh Project", lastFour: "4444", projectCreated: true, organizationCreated: true });
      expect((await sql("select id, name, active from organizations where id = 'org-fresh'")).rows).toEqual([{ id: "org-fresh", name: "Fresh Lab", active: true }]);
      expect((await sql("select id, organization_id, name, active from projects where id = 'proj_new'")).rows).toEqual([{ id: "proj_new", organization_id: "org-fresh", name: "Fresh Project", active: true }]);
      expect((await keyRows()).map((r) => r.project_id)).toEqual(["proj_new"]);
      expect((await audits()).map((a) => [a.action, a.target_id])).toEqual([
        ["organization.add", "org-fresh"],
        ["project.add", "proj_new"],
        ["project_key.add", expect.any(String)],
      ]);
      expect((await audits())[0]).toMatchObject({ actor: admin.email, detail: { name: "Fresh Lab", source: "project-key" } });
      expect((await audits())[2]).toMatchObject({ detail: expect.objectContaining({ organizationId: "org-fresh", projectId: "proj_new" }) });
      expectNoKey(await everythingStored());
    });

    it("sends the identifier with the key, and creates nothing when OpenAI says they do not belong together", async () => {
      const error = await lib.addProjectKey({ key: KEY_NEW, target: target({ id: "org-someoneelse" }) }, admin).catch((e: Error) => e);
      expect((error as Error).message).toContain("無法向 OpenAI 驗證這把金鑰與組織 ID");
      expectNoKey((error as Error).message);
      expect(openaiCalls).toContain(KEY_NEW);
      expect(await counts()).toEqual(untouched);
    });

    it("refuses an identifier Studio already has, before asking OpenAI", async () => {
      await expect(lib.addProjectKey({ key: KEY_NEW, target: target({ id: "org-a" }) }, admin)).rejects.toThrow("組織 ID 已存在");
      expect(openaiCalls).toEqual([]);
      expect(await counts()).toEqual(untouched);
    });

    it("refuses a name Studio already has however it is spelled, active or not, before asking OpenAI", async () => {
      await sql("update organizations set active = false where id = 'org-b'");
      for (const name of ["lab a", "LAB-A", "Ｌab　Ａ", "lab b"]) {
        await expect(lib.addProjectKey({ key: KEY_NEW, target: target({ name }) }, admin), name).rejects.toThrow("已有同名組織");
      }
      expect(openaiCalls).toEqual([]);
      expect(await counts()).toEqual(untouched);
    });

    it("is for administrators only, whoever manages what, and asks OpenAI nothing", async () => {
      for (const actor of [managerA, managerB, nobody]) await expect(lib.addProjectKey({ key: KEY_NEW, target: target() }, actor)).rejects.toBeInstanceOf(ForbiddenError);
      expect(openaiCalls).toEqual([]);
      expect(await counts()).toEqual(untouched);
    });

    it("refuses a key whose project Studio already holds, without creating the organization", async () => {
      openai[KEY_A1] = { status: 200, project: "proj_a1", organization: "org-fresh" };
      await expect(lib.addProjectKey({ key: KEY_A1, target: target() }, admin)).rejects.toThrow("此專案已存在於另一個組織");
      expect(await counts()).toEqual(untouched);
    });

    it("refuses a key that is not a project key without sending it anywhere", async () => {
      await expect(lib.addProjectKey({ key: KEY_USER, target: target() }, admin)).rejects.toThrow("不是專案金鑰");
      expect(openaiCalls).toEqual([]);
      expect(await counts()).toEqual(untouched);
    });

    it("leaves the other ways of adding a key as they were", async () => {
      expect(await add(KEY_A1)).toMatchObject({ projectCreated: false, organizationCreated: false });
      expect(await lib.addProjectKey({ key: KEY_NEW, target: { organizationId: "org-a", projectName: "Brand New" } }, admin)).toMatchObject({ projectCreated: true, organizationCreated: false });
    });

    it("lets a second key join the organization it created", async () => {
      await lib.addProjectKey({ key: KEY_NEW, target: target() }, admin);
      openai[KEY_X1] = { status: 200, project: "proj_second" };
      expect(await lib.addProjectKey({ key: KEY_X1, target: { organizationId: "org-fresh", projectName: "Second" } }, admin)).toMatchObject({ projectCreated: true, organizationCreated: false });
      expect((await sql("select organization_id from projects where id = 'proj_second'")).rows).toEqual([{ organization_id: "org-fresh" }]);
    });
  });

  describe("verifying a key", () => {
    it("asks OpenAI again and records when it last answered", async () => {
      const { id } = await add(KEY_A1);
      await sql("update project_keys set verified_at = '2026-01-01T00:00:00Z' where id = $1", [id]);
      expect(await lib.verifyProjectKey(id, admin)).toEqual({ ok: true });
      expect(new Date(String((await keyRows())[0].verified_at)).getTime()).toBeGreaterThan(Date.parse("2026-01-01T00:00:00Z"));
      expect(await audits()).toHaveLength(1);
    });

    it("audits a failure with its reason and leaves the key in place", async () => {
      const { id } = await add(KEY_A1);
      openai[KEY_A1] = { status: 401 };
      expect(await lib.verifyProjectKey(id, admin)).toEqual({ ok: false });
      openai[KEY_A1] = { status: 200, project: "proj_b1" };
      expect(await lib.verifyProjectKey(id, admin)).toEqual({ ok: false });

      expect((await audits()).slice(1).map((a) => [a.action, (a.detail as { reason: string }).reason])).toEqual([
        ["project_key.verify_failed", "refused"],
        ["project_key.verify_failed", "other_project"],
      ]);
      expect((await keyRows())[0].revoked_at).toBeNull();
      expectNoKey(await everythingStored());
    });

    it("is refused to a manager of another organization, before asking OpenAI", async () => {
      const { id } = await add(KEY_A1);
      openaiCalls = [];
      await expect(lib.verifyProjectKey(id, managerB)).rejects.toBeInstanceOf(ForbiddenError);
      expect(openaiCalls).toEqual([]);
    });

    it("refuses a revoked key and a key that does not exist", async () => {
      const { id } = await add(KEY_A1);
      await lib.revokeProjectKey(id, admin);
      await expect(lib.verifyProjectKey(id, admin)).rejects.toThrow("金鑰已撤銷");
      await expect(lib.verifyProjectKey(9999, admin)).rejects.toThrow("找不到金鑰");
    });
  });

  describe("revoking a key", () => {
    it("removes the sealed value, records who did it, and audits it", async () => {
      const { id } = await add(KEY_A1);
      expect(await lib.revokeProjectKey(id, managerA)).toEqual({ status: "revoked" });
      const [row] = await keyRows();
      expect(row).toMatchObject({ ciphertext: null, revoked_by: managerA.email });
      expect(row.revoked_at).not.toBeNull();
      expect((await audits()).map((a) => a.action)).toEqual(["project_key.add", "project_key.revoke"]);
      expect((await audits())[1].detail).toEqual({ projectId: "proj_a1", organizationId: "org-a", lastFour: "1111", fingerprint: sha(KEY_A1).slice(0, 8) });
      expectNoKey(await everythingStored());
    });

    it("does nothing the second time", async () => {
      const { id } = await add(KEY_A1);
      await lib.revokeProjectKey(id, admin);
      expect(await lib.revokeProjectKey(id, admin)).toEqual({ status: "already_revoked" });
      expect((await audits()).filter((a) => a.action === "project_key.revoke")).toHaveLength(1);
    });

    it("is refused to a manager of another organization, who leaves the key as it was", async () => {
      const { id } = await add(KEY_A1);
      await expect(lib.revokeProjectKey(id, managerB)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(lib.revokeProjectKey(id, nobody)).rejects.toBeInstanceOf(ForbiddenError);
      expect((await keyRows())[0]).toMatchObject({ revoked_at: null });
      expect(String((await keyRows())[0].ciphertext)).not.toBe("");
    });

    it("lets the same key be added again afterwards", async () => {
      const first = await add(KEY_A1);
      await lib.revokeProjectKey(first.id, admin);
      const again = await add(KEY_A1);
      expect(again).toMatchObject({ status: "added" });
      expect(again.id).not.toBe(first.id);
      expect((await keyRows()).map((r) => r.revoked_at === null)).toEqual([false, true]);
    });

    it("reports a key that does not exist", async () => {
      await expect(lib.revokeProjectKey(9999, admin)).rejects.toThrow("找不到金鑰");
    });
  });

  describe("what a manager can learn about other organizations", () => {
    const outcome = (promise: Promise<unknown>) => promise.then(() => "allowed", (e: unknown) => (e instanceof ForbiddenError ? "forbidden" : (e as Error).message));

    it("is told the same about a key or project that does not exist as about one that belongs to someone else", async () => {
      const { id } = await add(KEY_A1);
      openaiCalls = [];
      expect(await outcome(lib.verifyProjectKey(id, managerB))).toBe("forbidden");
      expect(await outcome(lib.verifyProjectKey(9999, managerB))).toBe("forbidden");
      expect(await outcome(lib.revokeProjectKey(id, managerB))).toBe("forbidden");
      expect(await outcome(lib.revokeProjectKey(9999, managerB))).toBe("forbidden");
      expect(await outcome(add(KEY_A1, "proj_a1", managerB))).toBe("forbidden");
      expect(await outcome(add(KEY_A1, "proj_missing", managerB))).toBe("forbidden");
      expect(openaiCalls).toEqual([]);
    });

    it("still tells an administrator what is missing", async () => {
      expect(await outcome(lib.verifyProjectKey(9999, admin))).toBe("找不到金鑰");
      expect(await outcome(lib.revokeProjectKey(9999, admin))).toBe("找不到金鑰");
      expect(await outcome(add(KEY_A1, "proj_missing", admin))).toBe("專案不存在");
    });
  });

  describe("what the database itself guarantees", () => {
    it("holds one active key per fingerprint across all projects", async () => {
      await add(KEY_A1);
      await expect(sql("insert into project_keys (project_id, ciphertext, fingerprint, last_four, created_by) values ('proj_b1', 'x', $1, '1111', 'sql')", [sha(KEY_A1)])).rejects.toThrow();
    });

    it("keeps a sealed value exactly while a key is not revoked", async () => {
      const { id } = await add(KEY_A1);
      await expect(sql("update project_keys set ciphertext = null where id = $1", [id])).rejects.toThrow();
      await expect(sql("update project_keys set revoked_at = now() where id = $1", [id])).rejects.toThrow();
    });
  });

  describe("the overview", () => {
    beforeEach(async () => {
      await add(KEY_A1, "proj_a1");
      await add(KEY_B1, "proj_b1");
      registry = [
        { name: "Lab A", project: [{ name: "A One", api_key: stored(KEY_A1) }, { name: "A Two", api_key: stored(KEY_A2) }] },
        { name: "Lab B", project: [{ name: "B One", api_key: stored("sk-proj-ffffffffffffffff77777") }] },
      ];
    });

    const labels = (overview: Awaited<ReturnType<Lib["projectKeyOverview"]>>) => overview.projects.map((p) => `${p.organizationName}: ${p.name}`);

    it("lists every active project to an administrator, and only their own organizations' to a manager", async () => {
      expect(labels(await lib.projectKeyOverview(admin))).toEqual(["Lab A: A One", "Lab A: A Two", "Lab B: B One"]);
      expect(labels(await lib.projectKeyOverview(managerA))).toEqual(["Lab A: A One", "Lab A: A Two"]);
      expect(labels(await lib.projectKeyOverview(managerB))).toEqual(["Lab B: B One"]);
      expect((await lib.projectKeyOverview(nobody)).projects).toEqual([]);
    });

    it("leaves out an inactive project", async () => {
      await sql("update projects set active = false where id = 'proj_a2'");
      expect(labels(await lib.projectKeyOverview(admin))).toEqual(["Lab A: A One", "Lab B: B One"]);
    });

    it("shows how each key compares with the registry, and how many registry keys a project without one has", async () => {
      const byName = Object.fromEntries((await lib.projectKeyOverview(admin)).projects.map((p) => [p.name, p]));
      expect(byName["A One"].keys[0].registry).toBe("same");
      expect(byName["B One"].keys[0].registry).toBe("different");
      expect(byName["A Two"]).toMatchObject({ keys: [], registryKeys: 1, registryGaps: { notProjectKey: 0, revoked: 0, elsewhere: 0, notHeld: 1 } });
    });

    it("says why the registry lists a key for a project Studio holds none for, whichever projects the viewer manages", async () => {
      await add(KEY_A2, "proj_a2");
      const [, , third] = await keyRows();
      await lib.revokeProjectKey(Number(third.id), admin);
      registry = [{ name: "Lab A", project: [{ name: "A Two", api_key: stored(KEY_A2) }, { name: "A Two", api_key: stored(KEY_B1) }, { name: "A Two", api_key: stored(KEY_USER) }, { name: "A Two", api_key: stored(KEY_TWO) }] }];
      for (const viewer of [admin, managerA]) {
        const overview = await lib.projectKeyOverview(viewer);
        const aTwo = overview.projects.find((p) => p.name === "A Two");
        // KEY_B1 is held under a project of Lab B, which a manager of Lab A cannot see; it is still a key filed elsewhere.
        expect(aTwo).toMatchObject({ keys: [], registryKeys: 4, registryGaps: { notProjectKey: 1, revoked: 1, elsewhere: 1, notHeld: 1 } });
        expect(overview.projects.find((p) => p.name === "A One")?.registryGaps).toEqual({ notProjectKey: 0, revoked: 0, elsewhere: 0, notHeld: 0 });
        expectNoKey(JSON.stringify(overview));
      }
    });

    it("recognises a key the registry lists under other names than Studio uses", async () => {
      await add(KEY_A2, "proj_a2");
      registry = [{ name: "Lab Z", project: [{ name: "Something else", api_key: stored(KEY_A2) }] }];
      const byName = Object.fromEntries((await lib.projectKeyOverview(admin)).projects.map((p) => [p.name, p]));
      expect(byName["A Two"].keys[0].registry).toBe("same");
      expect(byName["A One"].keys[0].registry).toBe("missing");
      expect(byName["B One"].keys[0].registry).toBe("missing");
    });

    it("says missing when the registry has no such project", async () => {
      registry = [];
      const overview = await lib.projectKeyOverview(admin);
      expect(overview.registryAvailable).toBe(true);
      expect(overview.projects[0].keys[0].registry).toBe("missing");
    });

    it("is metadata only: a short fingerprint, never the key or the sealed value", async () => {
      const overview = await lib.projectKeyOverview(admin);
      const text = JSON.stringify(overview);
      expectNoKey(text);
      expect(text).not.toContain("ciphertext");
      expect(text).not.toContain(sha(KEY_A1));
      expect(overview.projects[0].keys[0]).toMatchObject({ lastFour: "1111", fingerprint: sha(KEY_A1).slice(0, 8), createdBy: admin.email });
    });

    it("leaves the comparison empty, and still answers, when the registry is unreachable", async () => {
      registryStatusCode = 502;
      const overview = await lib.projectKeyOverview(admin);
      expect(overview.registryAvailable).toBe(false);
      expect(overview.projects.flatMap((p) => p.keys).map((k) => k.registry)).toEqual([null, null]);
      expect(overview.projects.map((p) => p.registryKeys)).toEqual([null, null, null]);
      expect(overview.projects.map((p) => p.registryGaps)).toEqual([null, null, null]);
    });

    it("does not show a revoked key", async () => {
      const [first] = await keyRows();
      await lib.revokeProjectKey(Number(first.id), admin);
      expect((await lib.projectKeyOverview(admin)).projects.flatMap((p) => p.keys)).toHaveLength(1);
    });
  });

  describe("importing the registry's keys", () => {
    beforeEach(() => {
      openai[KEY_REFUSED] = { status: 401 };
      openai[KEY_TWO] = { status: 200, project: "proj_a1" };
      registry = [
        {
          name: "Lab A",
          project: [
            { name: "A One", api_key: stored(KEY_A1) },
            { name: "Renamed in the registry", api_key: stored(KEY_A2) },
            { name: "Not in Studio", api_key: stored(KEY_NEW) },
            { name: "A One", api_key: stored(KEY_ODD) },
            { name: "Refused", api_key: stored(KEY_REFUSED) },
          ],
        },
        { name: "A different label for Lab B", project: [{ name: "B One (registry spelling)", api_key: stored(KEY_B1) }] },
      ];
    });

    it("files each key under the project OpenAI names, whatever the registry calls it, and reports the rest with a reason, never a key", async () => {
      const report = await lib.importRegistryKeys(admin);
      expect(report).toEqual({
        imported: 3,
        present: 0,
        revoked: 0,
        adopted: { organizations: 0, projects: 0 },
        problems: [
          { organization: "Lab A", project: "A One", reason: "not_project_key" },
          { organization: "Lab A", project: "Not in Studio", reason: "unknown_project" },
          { organization: "Lab A", project: "Refused", reason: "refused" },
        ],
        // The team is offered to be brought in, with the Studio organization of the same name as the suggestion.
        teams: [{ registryOrganization: "Lab A", organizationId: "org-a", projects: [{ projectId: "proj_new", name: "Not in Studio", keys: 1 }] }],
      });
      expectNoKey(JSON.stringify(report));
      expect((await keyRows()).map((r) => [r.project_id, r.fingerprint])).toEqual([
        ["proj_a1", sha(KEY_A1)],
        ["proj_a2", sha(KEY_A2)],
        ["proj_b1", sha(KEY_B1)],
      ]);
      expectNoKey(await everythingStored());
    });

    it("audits each import with the names the registry used, which can differ from Studio's", async () => {
      await lib.importRegistryKeys(admin);
      const imports = (await audits()).filter((a) => a.action === "project_key.import");
      expect(imports.map((a) => a.actor)).toEqual([admin.email, admin.email, admin.email]);
      expect(imports.map((a) => a.detail)).toEqual([
        { projectId: "proj_a1", organizationId: "org-a", lastFour: "1111", fingerprint: sha(KEY_A1).slice(0, 8), source: "rcsl-registry", registryOrganization: "Lab A", registryProject: "A One" },
        { projectId: "proj_a2", organizationId: "org-a", lastFour: "2222", fingerprint: sha(KEY_A2).slice(0, 8), source: "rcsl-registry", registryOrganization: "Lab A", registryProject: "Renamed in the registry" },
        { projectId: "proj_b1", organizationId: "org-b", lastFour: "3333", fingerprint: sha(KEY_B1).slice(0, 8), source: "rcsl-registry", registryOrganization: "A different label for Lab B", registryProject: "B One (registry spelling)" },
      ]);
    });

    it("trusts OpenAI over the registry when the registry's names point at another Studio project", async () => {
      registry = [{ name: "Lab B", project: [{ name: "B One", api_key: stored(KEY_A1) }] }];
      expect(await lib.importRegistryKeys(admin)).toMatchObject({ imported: 1, problems: [] });
      expect((await keyRows()).map((r) => r.project_id)).toEqual(["proj_a1"]);
    });

    it("keeps several keys of one project", async () => {
      registry = [{ name: "Lab A", project: [{ name: "A One", api_key: stored(KEY_A1) }, { name: "A One", api_key: stored(KEY_TWO) }] }];
      expect(await lib.importRegistryKeys(admin)).toMatchObject({ imported: 2, problems: [] });
      expect((await keyRows()).map((r) => r.project_id)).toEqual(["proj_a1", "proj_a1"]);
    });

    it("reports a key whose project is inactive in Studio as unknown, and stores nothing for it", async () => {
      await sql("update projects set active = false where id = 'proj_a2'");
      const report = await lib.importRegistryKeys(admin);
      expect(report.problems).toContainEqual({ organization: "Lab A", project: "Renamed in the registry", reason: "unknown_project" });
      expect((await keyRows()).map((r) => r.project_id)).toEqual(["proj_a1", "proj_b1"]);
    });

    it("sends only project keys it does not hold to OpenAI", async () => {
      await lib.importRegistryKeys(admin);
      // A refused key is tried on a second endpoint, so compare the keys, not the number of requests.
      expect([...new Set(openaiCalls)].sort()).toEqual([KEY_A1, KEY_A2, KEY_NEW, KEY_REFUSED, KEY_B1].sort());
    });

    it("counts what it already holds as present the second time, asks OpenAI only about the rest, and imports nothing twice", async () => {
      await lib.importRegistryKeys(admin);
      openaiCalls = [];
      const again = await lib.importRegistryKeys(admin);
      expect(again).toMatchObject({ imported: 0, present: 3 });
      expect(again.problems).toHaveLength(3);
      expect([...new Set(openaiCalls)].sort()).toEqual([KEY_NEW, KEY_REFUSED].sort());
      expect(await keyRows()).toHaveLength(3);
      expect((await audits()).filter((a) => a.action === "project_key.import")).toHaveLength(3);
    });

    it("is for administrators only, and does not even read the registry for anyone else", async () => {
      await expect(lib.importRegistryKeys(managerA)).rejects.toBeInstanceOf(ForbiddenError);
      expect(openaiCalls).toEqual([]);
      expect(await keyRows()).toEqual([]);
    });

    it("fails without storing anything when the registry cannot be read", async () => {
      registryStatusCode = 502;
      await expect(lib.importRegistryKeys(admin)).rejects.toThrow("無法讀取 RCSL 登錄表，匯入已中止");
      expect(await keyRows()).toEqual([]);
    });

    it("does not bring back a key revoked in Studio while the registry still lists it, and does not ask OpenAI about it", async () => {
      await lib.importRegistryKeys(admin);
      const [first] = await keyRows();
      await lib.revokeProjectKey(Number(first.id), admin);
      openaiCalls = [];
      const again = await lib.importRegistryKeys(admin);
      expect(again).toMatchObject({ imported: 0, present: 2, revoked: 1 });
      expect(openaiCalls).not.toContain(KEY_A1);
      expect((await keyRows()).filter((row) => row.revoked_at === null)).toHaveLength(2);
      expect(await keyRows()).toHaveLength(3);
    });
  });

  describe("bringing in the teams Studio does not hold", () => {
    beforeEach(() => {
      openai[KEY_X1] = { status: 200, project: "proj_x1", organization: "org-teamx" };
      openai[KEY_X2] = { status: 200, project: "proj_x1", organization: "org-teamx" };
      openai[KEY_X3] = { status: 200, project: "proj_x2", organization: "org-teamx" };
      openai[KEY_NEW] = { status: 200, project: "proj_new", organization: "org-a" };
      registry = [
        {
          name: "Team X",
          project: [
            { name: "Course 1", api_key: stored(KEY_X1) },
            { name: "Course 2", api_key: stored(KEY_X2) },
            { name: "Solo", api_key: stored(KEY_X3) },
          ],
        },
        { name: "Lab A", project: [{ name: "Not in Studio", api_key: stored(KEY_NEW) }] },
      ];
    });

    const teamX = { organizations: { "Team X": "org-teamx" }, names: {} };
    const rows = async (table: "organizations" | "projects") => (await sql(`select id, name${table === "projects" ? ", organization_id, active" : ""} from ${table} order by id`)).rows;

    it("offers each team with its projects and key counts, and creates nothing until given an organization id", async () => {
      const report = await lib.importRegistryKeys(admin);
      expect(report).toMatchObject({ imported: 0, adopted: { organizations: 0, projects: 0 } });
      expect(report.teams).toEqual([
        { registryOrganization: "Lab A", organizationId: "org-a", projects: [{ projectId: "proj_new", name: "Not in Studio", keys: 1 }] },
        { registryOrganization: "Team X", organizationId: null, projects: [{ projectId: "proj_x1", name: "Course", keys: 2 }, { projectId: "proj_x2", name: "Solo", keys: 1 }] },
      ]);
      expect(await rows("organizations")).toHaveLength(2);
      expect(await rows("projects")).toHaveLength(3);
    });

    it("creates the organization and projects of a team and files every key, auditing each step, never a key", async () => {
      const report = await lib.importRegistryKeys(admin, undefined, teamX);
      expect(report).toMatchObject({ imported: 3, adopted: { organizations: 1, projects: 2 } });
      expect(report.problems).toEqual([{ organization: "Lab A", project: "Not in Studio", reason: "unknown_project" }]);
      expect(report.teams.map((team) => team.registryOrganization)).toEqual(["Lab A"]);
      expect(await rows("organizations")).toContainEqual({ id: "org-teamx", name: "Team X" });
      expect(await rows("projects")).toEqual(expect.arrayContaining([
        { id: "proj_x1", name: "Course", organization_id: "org-teamx", active: true },
        { id: "proj_x2", name: "Solo", organization_id: "org-teamx", active: true },
      ]));
      expect((await keyRows()).map((r) => [r.project_id, r.fingerprint])).toEqual([["proj_x1", sha(KEY_X1)], ["proj_x1", sha(KEY_X2)], ["proj_x2", sha(KEY_X3)]]);
      const events = await audits();
      expect(events.filter((e) => e.action === "organization.add")).toEqual([expect.objectContaining({ actor: admin.email, target_id: "org-teamx", detail: { name: "Team X", source: "rcsl-registry" } })]);
      expect(events.filter((e) => e.action === "project.add").map((e) => e.target_id)).toEqual(["proj_x1", "proj_x2"]);
      expect(events.filter((e) => e.action === "project_key.import").every((e) => (e.detail as { organizationId: string }).organizationId === "org-teamx")).toBe(true);
      expectNoKey(JSON.stringify(report) + (await everythingStored()));
    });

    it("uses the project names the administrator gave in place of the proposed ones", async () => {
      await lib.importRegistryKeys(admin, undefined, { organizations: { "Team X": "org-teamx" }, names: { proj_x1: "  Chosen name  " } });
      expect((await rows("projects")).filter((p) => String(p.id).startsWith("proj_x")).map((p) => [p.id, p.name])).toEqual([["proj_x1", "Chosen name"], ["proj_x2", "Solo"]]);
    });

    it("checks the organization id against every key of the team, and creates nothing when it does not match", async () => {
      const report = await lib.importRegistryKeys(admin, undefined, { organizations: { "Team X": "org-someone-else" }, names: {} });
      expect(report).toMatchObject({ imported: 0, adopted: { organizations: 0, projects: 0 } });
      expect(report.problems.filter((p) => p.reason === "organization_mismatch").map((p) => p.project).sort()).toEqual(["Course 1", "Course 2", "Solo"]);
      expect(report.teams.map((team) => team.registryOrganization)).toContain("Team X");
      expect(await rows("organizations")).toHaveLength(2);
      expect(await rows("projects")).toHaveLength(3);
      expect(await keyRows()).toEqual([]);
      expect(await audits()).toEqual([]);
    });

    it("brings in only the keys that match when a team's keys belong to different organizations", async () => {
      openai[KEY_X3] = { status: 200, project: "proj_x2", organization: "org-another" };
      const report = await lib.importRegistryKeys(admin, undefined, teamX);
      expect(report).toMatchObject({ imported: 2, adopted: { organizations: 1, projects: 1 } });
      expect(report.problems).toContainEqual({ organization: "Team X", project: "Solo", reason: "organization_mismatch" });
      expect((await rows("projects")).map((p) => p.id)).not.toContain("proj_x2");
    });

    it("joins an organization Studio already holds when given its id, without creating it again", async () => {
      const report = await lib.importRegistryKeys(admin, undefined, { organizations: { "Lab A": "org-a" }, names: {} });
      expect(report).toMatchObject({ imported: 1, adopted: { organizations: 0, projects: 1 } });
      expect(await rows("projects")).toContainEqual({ id: "proj_new", name: "Not in Studio", organization_id: "org-a", active: true });
      expect((await audits()).filter((e) => e.action === "organization.add")).toEqual([]);
    });

    it("refuses when the project or organization exists but cannot take the key, and creates nothing", async () => {
      await sql("insert into projects (id, organization_id, name, active) values ('proj_new', 'org-b', 'Elsewhere', false)");
      expect(await lib.importRegistryKeys(admin, undefined, { organizations: { "Lab A": "org-a" }, names: {} })).toMatchObject({ imported: 0, adopted: { organizations: 0, projects: 0 } });
      await sql("delete from projects where id = 'proj_new'");
      await sql("update organizations set active = false where id = 'org-a'");
      const report = await lib.importRegistryKeys(admin, undefined, { organizations: { "Lab A": "org-a" }, names: {} });
      expect(report.problems).toContainEqual({ organization: "Lab A", project: "Not in Studio", reason: "conflict" });
      expect(await keyRows()).toEqual([]);
      expect((await rows("projects")).map((p) => p.id)).not.toContain("proj_new");
    });

    it("is repeatable: a second run files nothing twice and creates nothing again", async () => {
      await lib.importRegistryKeys(admin, undefined, teamX);
      const again = await lib.importRegistryKeys(admin, undefined, teamX);
      expect(again).toMatchObject({ imported: 0, adopted: { organizations: 0, projects: 0 } });
      expect(await keyRows()).toHaveLength(3);
      expect((await audits()).filter((e) => e.action === "organization.add")).toHaveLength(1);
    });

    it("is for administrators only", async () => {
      await expect(lib.importRegistryKeys(managerA, undefined, teamX)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await rows("organizations")).toHaveLength(2);
    });
  });
});
