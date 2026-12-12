// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("what a class did with its agents, from Logs", () => {
  let lib: typeof import("../src/lib/class-usage");
  let logs: typeof import("../src/lib/logs");
  let classes: typeof import("../src/lib/classes");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  // t1 teaches and has a role in project p1 only; the class also holds an agent of p2.
  const t1 = { email: "t1@example.com", isAdmin: false };
  const t2 = { email: "t2@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };

  type Call = { url: string; method: string; headers: Headers; body: Record<string, unknown> | null };
  let calls: Call[];
  let usageAnswer: () => Response | Promise<Response>;

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const usageCalls = () => calls.filter((c) => c.url.endsWith("/v1/accounts/usage"));
  const item = (account: string, agent: string, text: number, conversations: number, lastUsed: string | null = "2026-12-02T11:00:00.000+08:00") => ({
    account, agent, turns: { text, next_button: 0, touch: 0, attachment: 0, next_step: 0, timeout: 0, start: 0 }, conversations, last_used: lastUsed,
  });
  const scopeOf = (call: Call): [string, string][] => JSON.parse(Buffer.from(call.headers.get("x-studio-scope") ?? "", "base64url").toString("utf8"));

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/class-usage");
    logs = await import("../src/lib/logs");
    classes = await import("../src/lib/classes");
  });

  beforeEach(async () => {
    process.env.LOGS_API = "http://logs.test/api";
    process.env.LOGS_SERVICE_TOKEN = "t".repeat(40);
    logs.resetScopeAliasCache();
    calls = [];
    usageAnswer = () => json({ items: [] });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      calls.push({ url: target, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: typeof init?.body === "string" ? JSON.parse(init.body) : null });
      return target.endsWith("/v1/agents") ? json([]) : usageAnswer();
    });
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('t2@example.com',false),('a@example.com',true)");
    await sql("insert into organizations (id, name) values ('o1','Org One'),('o2','Org Two')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true),('p2','o2','Proj Two',true)");
    await sql("insert into memberships (user_email, project_id, role) values ('t1@example.com','p1','viewer')");
    await sql("insert into agents (id, project_id, name, published_version) values ('a-p1','p1','Alpha',1),('a-p2','p2','Charlie',1)");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.LOGS_API;
    delete process.env.LOGS_SERVICE_TOKEN;
  });

  afterAll(async () => {
    await end();
  });

  const make = async (owner = t1) => (await classes.createClass(owner, "Section A")).id;
  const student = async (classId: string, no: string, bound: { email: string; sub: string | null } | null = null) =>
    String(
      (
        await sql(
          "insert into roster (class_id, student_no, name, invite_hash, bound_email, bound_sub) values ($1,$2,$3, md5($4::text), $5, $6) returning id",
          [classId, no, `Student ${no}`, `${classId}:${no}`, bound?.email ?? null, bound?.sub ?? null],
        )
      ).rows[0].id,
    );
  const giveClass = (classId: string, agentId: string) => sql("insert into class_agents (class_id, agent_id) values ($1,$2)", [classId, agentId]);
  const giveStudent = (rosterId: string, agentId: string) => sql("insert into roster_agents (roster_id, agent_id) values ($1,$2)", [rosterId, agentId]);
  const bindable = async (email: string, sub: string | null) => {
    await sql("insert into users (email, google_sub) values ($1,$2) on conflict (email) do nothing", [email, sub]);
    return { email, sub };
  };

  it("is refused for a class the person does not teach, as if there were none, and asks Logs nothing", async () => {
    const c = await make();
    expect(await lib.getClassUsage(t2, c)).toBeNull();
    expect(await lib.getClassUsage(t1, "00000000-0000-4000-8000-000000000000")).toBeNull();
    expect(await lib.getClassUsage(t1, "not-a-uuid")).toBeNull();
    expect(calls).toEqual([]);
  });

  it("says Logs is not connected when it is not configured, without asking", async () => {
    const c = await make();
    delete process.env.LOGS_SERVICE_TOKEN;
    expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unconfigured" });
    process.env.LOGS_SERVICE_TOKEN = "t".repeat(40);
    delete process.env.LOGS_API;
    expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unconfigured" });
    expect(calls).toEqual([]);
  });

  it("has every figure zero, and does not ask, when nothing was given to the class or to a student", async () => {
    const c = await make();
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    await student(c, "2");
    const result = await lib.getClassUsage(t1, c);
    expect(result).toMatchObject({ status: "ok", noAgents: true });
    if (result?.status !== "ok") throw new Error("not ok");
    expect(result.students.map((s) => [s.studentNo, s.state, s.conversations])).toEqual([["1", "ready", 0], ["2", "unbound", 0]]);
    expect(calls).toEqual([]);
  });

  it("does not ask either when no student has an account Logs could know", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1");
    await student(c, "2", await bindable("s2@example.com", null));
    const result = await lib.getClassUsage(t1, c);
    expect(result).toMatchObject({ status: "ok", noAgents: false });
    if (result?.status !== "ok") throw new Error("not ok");
    expect(result.students.map((s) => s.state)).toEqual(["unbound", "noAccount"]);
    expect(calls).toEqual([]);
  });

  it("asks Logs once, with the bound accounts and every agent anyone may use, in the class's period and counted kinds", async () => {
    const c = await make();
    await sql("update classes set stats_from = '2026-09-14', stats_to = '2026-12-31', counted_inputs = '[\"text\",\"touch\"]' where id = $1", [c]);
    await giveClass(c, "a-p1");
    const s1 = await student(c, "1", await bindable("s1@example.com", "sub-1"));
    await student(c, "2", await bindable("s2@example.com", "sub-2"));
    await student(c, "3");
    await giveStudent(s1, "a-p2");
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 3, 2), item("sub-1", "a-p2", 4, 1, "2026-12-05T09:00:00.000+08:00"), item("sub-2", "a-p2", 99, 9)] });
    const result = await lib.getClassUsage(t1, c);
    expect(usageCalls()).toHaveLength(1);
    const call = usageCalls()[0];
    expect(call.method).toBe("POST");
    expect(call.url).toBe("http://logs.test/api/v1/accounts/usage");
    expect(call.headers.get("x-studio-user")).toBe("t1@example.com");
    expect(call.headers.get("x-studio-token")).toBe("t".repeat(40));
    expect(call.headers.get("content-type")).toBe("application/json");
    expect(call.body).toEqual({
      accounts: ["sub-1", "sub-2"].sort(),
      agents: ["a-p1", "a-p2"],
      counted: ["text", "touch"],
      since: "2026-09-14T00:00:00+08:00",
      until: "2027-01-01T00:00:00+08:00",
    });
    expect((call.body!.accounts as string[]).slice().sort()).toEqual(["sub-1", "sub-2"]);
    if (result?.status !== "ok") throw new Error("not ok");
    const [one, two, three] = result.students;
    // Student 1 holds a-p2 on their own, so it counts for them; student 2 does not, so their 99 is left out.
    expect([one.byKind.text, one.conversations, one.lastUsed]).toEqual([7, 3, "2026-12-05"]);
    expect([two.byKind.text, two.conversations, two.lastUsed, two.state]).toEqual([0, 0, null, "ready"]);
    expect(three.state).toBe("unbound");
  });

  it("does not ask about an account whose user is gone: such a student is no longer bound", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    const orphan = await student(c, "2", await bindable("s2@example.com", "sub-2"));
    await sql("update roster set bound_email = null where id = $1", [orphan]);
    const result = await lib.getClassUsage(t1, c);
    expect(usageCalls()[0].body?.accounts).toEqual(["sub-1"]);
    if (result?.status !== "ok") throw new Error("not ok");
    expect(result.students.map((s) => s.state)).toEqual(["ready", "unbound"]);
  });

  it("leaves out a period end that is open, and removed students and their accounts", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    const gone = await student(c, "2", await bindable("s2@example.com", "sub-2"));
    await sql("update roster set removed_at = now() where id = $1", [gone]);
    const result = await lib.getClassUsage(t1, c);
    expect(usageCalls()[0].body).toEqual({ accounts: ["sub-1"], agents: ["a-p1"], counted: ["text", "next_button", "touch", "attachment"] });
    if (result?.status !== "ok") throw new Error("not ok");
    expect(result.students.map((s) => s.studentNo)).toEqual(["1"]);
  });

  it("limits Logs to the projects of the class's agents, whatever role the teacher holds, and never as an administrator", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await giveClass(c, "a-p2");
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    await lib.getClassUsage(t1, c);
    const scoped = usageCalls()[0];
    // t1 has a role in p1 alone, yet the class's agent of p2 is in the scope too.
    expect(scopeOf(scoped).sort()).toEqual([["Org One", "Proj One"], ["Org Two", "Proj Two"]]);
    expect(scoped.headers.get("x-studio-admin")).toBeNull();
    calls = [];
    // An administrator reads the class's projects and no others.
    await sql("delete from class_agents where class_id = $1 and agent_id = 'a-p2'", [c]);
    logs.resetScopeAliasCache();
    await lib.getClassUsage(admin, c);
    const asAdmin = usageCalls()[0];
    expect(asAdmin.headers.get("x-studio-admin")).toBeNull();
    expect(scopeOf(asAdmin)).toEqual([["Org One", "Proj One"]]);
    expect(asAdmin.headers.get("x-studio-user")).toBe("a@example.com");
  });

  it("opens on a class whose agent is archived or unpublished, since what happened before still happened", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await sql("update agents set archived_at = now(), published_version = null where id = 'a-p1'");
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 2, 1)] });
    const result = await lib.getClassUsage(t1, c);
    if (result?.status !== "ok") throw new Error("not ok");
    expect(result.students[0].byKind.text).toBe(2);
  });

  it("says Logs is unavailable, and not that nobody used anything, when it fails in any way", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    const failures: (() => Response | Promise<Response>)[] = [
      // An error status is never read as an answer, however well-formed the body.
      () => json({ items: [item("sub-1", "a-p1", 5, 5)] }, 503),
      () => json({ items: [] }, 500),
      () => json({ detail: "x" }, 500),
      () => json({ detail: "x" }, 401),
      () => json({ detail: "x" }, 422),
      () => json({ items: "x" }),
      () => json({ items: [{ account: "sub-1" }] }),
      () => json(null),
      () => new Response("not json", { status: 200 }),
      () => {
        throw new Error("connection refused");
      },
    ];
    for (const fail of failures) {
      usageAnswer = fail;
      expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unavailable" });
    }
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 1, 1)] });
    expect(await lib.getClassUsage(t1, c)).toMatchObject({ status: "ok" });
  });

  it("says the scope is too large when the class's agents are in too many projects", async () => {
    const c = await make();
    await sql(`insert into organizations (id, name) select 'big' || g, repeat('O', 120) || g from generate_series(1, 60) g`);
    await sql(`insert into projects (id, organization_id, name, active) select 'bp' || g, 'big' || g, repeat('P', 120) || g, true from generate_series(1, 60) g`);
    await sql(`insert into agents (id, project_id, name, published_version) select 'ba' || g, 'bp' || g, 'B' || g, 1 from generate_series(1, 60) g`);
    await sql(`insert into class_agents (class_id, agent_id) select $1, 'ba' || g from generate_series(1, 60) g`, [c]);
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    expect(await lib.getClassUsage(t1, c)).toEqual({ status: "tooLarge" });
    expect(usageCalls()).toEqual([]);
  });
});
