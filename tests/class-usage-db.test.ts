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
  let usageAnswer: (call: Call) => Response | Promise<Response>;
  let agentsAnswer: () => Response | Promise<Response>;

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
    agentsAnswer = () => json([]);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const target = String(input);
      const call = { url: target, method: init?.method ?? "GET", headers: new Headers(init?.headers), body: typeof init?.body === "string" ? JSON.parse(init.body) : null };
      calls.push(call);
      return target.endsWith("/v1/agents") ? agentsAnswer() : usageAnswer(call);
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
    // With no agent there is nothing to count, so a bound student has no light to be given either.
    expect(result.students.map((s) => [s.studentNo, s.state, s.conversations])).toEqual([["1", "noAgents", 0], ["2", "unbound", 0]]);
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

  it("only queries and grades the students with assignments when there is no class-wide agent", async () => {
    const c = await make();
    const assigned = await student(c, "1", await bindable("s1@example.com", "sub-1"));
    await student(c, "2", await bindable("s2@example.com", "sub-2"));
    await giveStudent(assigned, "a-p1");
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 4, 1)] });

    const result = await lib.getClassUsage(t1, c);

    expect(usageCalls()).toHaveLength(1);
    expect(usageCalls()[0].body?.accounts).toEqual(["sub-1"]);
    expect(result).toMatchObject({
      status: "ok", noAgents: false, students: [
        { studentNo: "1", state: "ready", byKind: { text: 4 } },
        { studentNo: "2", state: "noAgents", byKind: { text: 0 } },
      ],
    });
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
      () => json({ detail: "x" }, 502),
      () => json({ detail: "x" }, 408),
      () => json({ detail: "x" }, 429),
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
  it("says Logs refused the request, which reloading will not change, for a status that blames the request", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", await bindable("s1@example.com", "sub-1"));
    for (const status of [400, 401, 403, 404, 413, 422]) {
      usageAnswer = () => json({ detail: "x" }, status);
      expect(await lib.getClassUsage(t1, c), `status ${status}`).toEqual({ status: "rejected" });
    }
  });

  describe("the spellings Logs holds for a project", () => {
    // Logs files the agent under other spellings than Studio's "Org One" / "Proj One", and matches a scope by exact names.
    const LOGS_SPELLING = ["ORG-one", "PROJ-one"];
    const logsAgentList = () => json([{ prompt_id: "a-p1", org: LOGS_SPELLING[0], project: LOGS_SPELLING[1] }]);
    const likeLogs = (call: Call) => {
      const inScope = scopeOf(call).some(([org, project]) => org === LOGS_SPELLING[0] && project === LOGS_SPELLING[1]);
      return json({ items: inScope ? [item("sub-1", "a-p1", 9, 3)] : [] });
    };
    let c: string;
    beforeEach(async () => {
      c = await make();
      await giveClass(c, "a-p1");
      await student(c, "1", await bindable("s1@example.com", "sub-1"));
      usageAnswer = likeLogs;
    });
    afterEach(() => vi.useRealTimers());

    it("counts what Logs holds under another spelling when the agent list says so (the control for the next tests)", async () => {
      agentsAnswer = logsAgentList;
      const result = await lib.getClassUsage(t1, c);
      if (result?.status !== "ok") throw new Error(JSON.stringify(result));
      expect(result.students[0].byKind.text).toBe(9);
    });

    it("says Logs is unavailable, not that nobody used anything, when the agent list cannot be read", async () => {
      for (const fail of [() => json({ detail: "x" }, 500), () => json({ not: "a list" }), () => new Response("no", { status: 200 }), () => { throw new Error("timed out"); }]) {
        logs.resetScopeAliasCache();
        agentsAnswer = fail;
        expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unavailable" });
      }
      // Without the spellings Logs would have answered 200 with nothing, which the page would show as red lights.
      expect(usageCalls()).toEqual([]);
    });

    it("does not go on with older lists when refreshing them fails, and recovers after the failure is forgotten", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      agentsAnswer = logsAgentList;
      expect((await lib.getClassUsage(t1, c))?.status).toBe("ok");
      // The lists are kept for minutes; past that they are read again, and now Logs cannot say.
      vi.setSystemTime(Date.now() + 6 * 60_000);
      agentsAnswer = () => json({ detail: "x" }, 500);
      expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unavailable" });
      // A failure is remembered for a short while, so Logs is not asked again at once, even if it has recovered.
      agentsAnswer = logsAgentList;
      const asked = calls.filter((x) => x.url.endsWith("/v1/agents")).length;
      expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unavailable" });
      expect(calls.filter((x) => x.url.endsWith("/v1/agents")).length).toBe(asked);
      vi.setSystemTime(Date.now() + 31_000);
      expect((await lib.getClassUsage(t1, c))?.status).toBe("ok");
    });
  });

  describe("a class larger than one request to Logs holds", () => {
    // 2,050 bound students and 1,100 agents: three chunks of accounts by two of agents.
    beforeEach(async () => {
      await sql("insert into agents (id, project_id, name, published_version) select 'big-' || lpad(g::text, 4, '0'), 'p1', 'B' || g, 1 from generate_series(1, 1100) g");
      await sql("insert into users (email, google_sub) select 'u' || g || '@example.com', 'sub-' || lpad(g::text, 4, '0') from generate_series(1, 2050) g");
    });
    const fill = async () => {
      const c = await make();
      await sql("insert into class_agents (class_id, agent_id) select $1, id from agents where id like 'big-%'", [c]);
      await sql(
        "insert into roster (class_id, student_no, name, invite_hash, bound_email, bound_sub) select $1, lpad(g::text, 5, '0'), 'S' || g, md5(g::text), 'u' || g || '@example.com', 'sub-' || lpad(g::text, 4, '0') from generate_series(1, 2050) g",
        [c],
      );
      return c;
    };

    it("asks in requests of at most a thousand accounts and a thousand agents, each account and agent meeting once, and adds up the answers", async () => {
      const c = await fill();
      // One turn pair per request: the first account and first agent that the request holds.
      usageAnswer = (call) => {
        const body = call.body as { accounts: string[]; agents: string[] };
        return json({ items: [item(body.accounts[0], body.agents[0], 1, 1)] });
      };
      const result = await lib.getClassUsage(t1, c);
      expect(usageCalls()).toHaveLength(6);
      for (const call of usageCalls()) {
        const body = call.body as { accounts: string[]; agents: string[] };
        expect(body.accounts.length).toBeLessThanOrEqual(1000);
        expect(body.agents.length).toBeLessThanOrEqual(1000);
      }
      // Every account meets every agent exactly once. Checked chunk by chunk, since listing the 2,255,000 pairs takes longer than the test may.
      const bodies = usageCalls().map((call) => call.body as { accounts: string[]; agents: string[] });
      const accountChunks = new Map<string, string[][]>();
      for (const body of bodies) accountChunks.set(body.accounts.join(","), [...(accountChunks.get(body.accounts.join(",")) ?? []), body.agents]);
      const accounts = [...accountChunks.keys()].flatMap((key) => key.split(","));
      expect([accounts.length, new Set(accounts).size]).toEqual([2050, 2050]);
      for (const agentChunks of accountChunks.values()) {
        const agents = agentChunks.flat();
        expect([agents.length, new Set(agents).size]).toEqual([1100, 1100]);
      }
      if (result?.status !== "ok") throw new Error(JSON.stringify(result));
      expect(result.students).toHaveLength(2050);
      // Students 1, 1001 and 2001 each head a chunk of accounts and are asked about agents 1 and 1001: two turns each.
      const byNo = new Map(result.students.map((s) => [s.studentNo, s]));
      expect(byNo.get("00001")?.byKind.text).toBe(2);
      expect(byNo.get("01001")?.byKind.text).toBe(2);
      expect(byNo.get("02001")?.byKind.text).toBe(2);
      expect(byNo.get("00002")?.byKind.text).toBe(0);
      // Seeding 2,050 students alone takes seconds on a busy machine.
    }, 20_000);

    it("says the class is too large, and asks Logs nothing, when it would take more than sixteen requests", async () => {
      // Five chunks of accounts by four of agents is twenty requests.
      await sql("insert into agents (id, project_id, name, published_version) select 'more-' || lpad(g::text, 4, '0'), 'p1', 'M' || g, 1 from generate_series(1, 2000) g");
      await sql("insert into users (email, google_sub) select 'v' || g || '@example.com', 'subv-' || lpad(g::text, 4, '0') from generate_series(1, 2000) g");
      const c = await fill();
      await sql("insert into class_agents (class_id, agent_id) select $1, id from agents where id like 'more-%'", [c]);
      await sql(
        "insert into roster (class_id, student_no, name, invite_hash, bound_email, bound_sub) select $1, 'v' || lpad(g::text, 5, '0'), 'V' || g, md5('v' || g::text), 'v' || g || '@example.com', 'subv-' || lpad(g::text, 4, '0') from generate_series(1, 2000) g",
        [c],
      );
      expect(await lib.getClassUsage(t1, c)).toEqual({ status: "tooLarge" });
      expect(usageCalls()).toEqual([]);
    });

    it("fails the whole page when any one request fails, since the others would be partial figures shown as whole", async () => {
      const c = await fill();
      let n = 0;
      usageAnswer = () => (++n === 4 ? json({ detail: "x" }, 502) : json({ items: [] }));
      expect(await lib.getClassUsage(t1, c)).toEqual({ status: "unavailable" });
      n = 0;
      usageAnswer = () => (++n === 2 ? json({ detail: "x" }, 422) : json({ items: [] }));
      expect(await lib.getClassUsage(t1, c)).toEqual({ status: "rejected" });
    });
  });
});
