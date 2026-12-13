// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
// The route runs for real here, the order of its checks included; only the sign-in and the Logs service are stood in.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const getCurrentUser = vi.fn();
vi.mock("../src/lib/authz", () => ({ getCurrentUser: () => getCurrentUser() }));
vi.mock("../src/lib/i18n-server", () => ({ getTranslator: async () => (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("GET /api/classes/[id]/results with the real checks", () => {
  let route: typeof import("../src/app/api/classes/[id]/results/route");
  let logs: typeof import("../src/lib/logs");
  let classes: typeof import("../src/lib/classes");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t1@example.com", isAdmin: false, isMember: true };
  const other = { email: "t2@example.com", isAdmin: false, isMember: true };
  const outsider = { email: "x@example.com", isAdmin: false, isMember: false };
  let logsCalls: number;
  let usageAnswer: () => Response | Promise<Response>;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const call = (id: string, headers: Record<string, string> = {}) =>
    route.GET(new Request(`http://studio.test/api/classes/${id}/results`, { headers }), { params: Promise.resolve({ id }) } as never);
  const audit = async () => (await sql("select actor from audit_events where action = 'class.results_export'")).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    route = await import("../src/app/api/classes/[id]/results/route");
    logs = await import("../src/lib/logs");
    classes = await import("../src/lib/classes");
  });

  beforeEach(async () => {
    process.env.LOGS_API = "http://logs.test/api";
    process.env.LOGS_SERVICE_TOKEN = "t".repeat(40);
    logs.resetScopeAliasCache();
    logsCalls = 0;
    usageAnswer = () => json({ items: [] });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/v1/agents")) return json([]);
      logsCalls += 1;
      return usageAnswer();
    });
    getCurrentUser.mockReset().mockResolvedValue(teacher);
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('t2@example.com',false),('x@example.com',false)");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true)");
    await sql("insert into agents (id, project_id, name, published_version) values ('a-p1','p1','Alpha',1)");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LOGS_API;
    delete process.env.LOGS_SERVICE_TOKEN;
  });

  afterAll(async () => {
    await end();
  });

  const classWithStudent = async () => {
    const id = (await classes.createClass(teacher, "Section A")).id;
    await sql("insert into class_agents (class_id, agent_id) values ($1,'a-p1')", [id]);
    await sql("insert into users (email, google_sub) values ('s1@example.com','sub-1')");
    await sql("insert into roster (class_id, student_no, name, invite_hash, bound_email, bound_sub) values ($1,'1','Ann', md5('x'), 's1@example.com', 'sub-1')", [id]);
    return id;
  };

  it("answers a class someone else teaches and a class that does not exist with the same 404, byte for byte", async () => {
    const id = await classWithStudent();
    getCurrentUser.mockResolvedValue(other);
    const notMine = await call(id);
    const missing = await call("00000000-0000-4000-8000-000000000000");
    const garbage = await call("not-a-uuid");
    expect([notMine.status, missing.status, garbage.status]).toEqual([404, 404, 404]);
    const bodies = await Promise.all([notMine, missing, garbage].map((r) => r.text()));
    expect(new Set(bodies).size).toBe(1);
    expect(new Set([notMine, missing, garbage].map((r) => r.headers.get("content-type"))).size).toBe(1);
    expect(logsCalls).toBe(0);
    expect(await audit()).toEqual([]);
  });

  it("answers someone with no access to classes the same 404, without a lookup", async () => {
    const id = await classWithStudent();
    getCurrentUser.mockResolvedValue(outsider);
    const response = await call(id);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(await (await call("00000000-0000-4000-8000-000000000000")).text());
    expect(logsCalls).toBe(0);
  });

  it("checks sign-in first and the class before Logs, so a 503 is only ever heard by the class's teacher", async () => {
    const id = await classWithStudent();
    usageAnswer = () => json({}, 500);
    getCurrentUser.mockResolvedValue(null);
    expect((await call(id)).status).toBe(401);
    getCurrentUser.mockResolvedValue(other);
    expect((await call(id)).status).toBe(404);
    expect(logsCalls).toBe(0);
    getCurrentUser.mockResolvedValue(teacher);
    const away = await call(id);
    expect(away.status).toBe(503);
    expect(away.headers.get("content-type")).not.toContain("spreadsheet");
    expect(logsCalls).toBe(1);
    expect(await audit()).toEqual([]);
  });

  it("sends the file to the class's teacher once, records it, and refuses a cross-site start before any of that", async () => {
    const id = await classWithStudent();
    const crossSite = await call(id, { "sec-fetch-site": "cross-site" });
    expect(crossSite.status).toBe(403);
    expect(logsCalls).toBe(0);
    expect(await audit()).toEqual([]);
    const ok = await call(id, { "sec-fetch-site": "same-origin" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("spreadsheet");
    expect((await ok.arrayBuffer()).byteLength).toBeGreaterThan(100);
    expect(await audit()).toEqual([{ actor: "t1@example.com" }]);
  });
});
