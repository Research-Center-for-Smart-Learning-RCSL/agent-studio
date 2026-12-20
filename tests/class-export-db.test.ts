// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { grid, readXlsx } from "./support/read-xlsx";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("the results of a class as a workbook", () => {
  let lib: typeof import("../src/lib/class-export");
  let logs: typeof import("../src/lib/logs");
  let classes: typeof import("../src/lib/classes");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const t1 = { email: "t1@example.com", isAdmin: false };
  const t2 = { email: "t2@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const t = (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));
  const NOW = new Date("2026-12-13T01:05:00Z");

  let usageCalls: number;
  let usageAnswer: () => Response | Promise<Response>;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const item = (account: string, agent: string, text: number, conversations: number) => ({
    account, agent, turns: { text, next_button: 1, touch: 0, attachment: 0, next_step: 9, timeout: 9, start: 9 }, conversations, last_used: "2026-12-02T11:00:00.000+08:00",
  });
  const audit = async () => (await sql("select actor, action, target_type, target_id, detail from audit_events where action = 'class.results_export' order by id")).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/class-export");
    logs = await import("../src/lib/logs");
    classes = await import("../src/lib/classes");
  });

  beforeEach(async () => {
    process.env.LOGS_API = "http://logs.test/api";
    process.env.LOGS_SERVICE_TOKEN = "t".repeat(40);
    logs.resetScopeAliasCache();
    usageCalls = 0;
    usageAnswer = () => json({ items: [] });
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/v1/agents")) return json([]);
      usageCalls += 1;
      return usageAnswer();
    });
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('t2@example.com',false),('a@example.com',true)");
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

  const make = async (owner = t1, name = "Section A") => (await classes.createClass(owner, name)).id;
  const bindable = async (email: string, sub: string | null) => {
    await sql("insert into users (email, google_sub) values ($1,$2) on conflict (email) do nothing", [email, sub]);
    return { email, sub };
  };
  const student = async (classId: string, no: string, name: string, bound: { email: string; sub: string | null } | null = null) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash, bound_email, bound_sub) values ($1,$2,$3, md5($4::text), $5, $6) returning id", [classId, no, name, `${classId}:${no}`, bound?.email ?? null, bound?.sub ?? null])).rows[0].id);
  const giveClass = (classId: string, agentId: string) => sql("insert into class_agents (class_id, agent_id) values ($1,$2)", [classId, agentId]);

  async function workbook(classId: string, viewer = t1) {
    const result = await lib.exportClassResults(viewer, classId, t, {}, NOW);
    if (result.status !== "ok") throw new Error(`not ok: ${result.status}`);
    return { result, sheets: readXlsx(result.bytes).sheets };
  }

  it("is not found, and leaves no trace, for a class the person does not teach or one that does not exist", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", "S1", await bindable("s1@example.com", "sub-1"));
    expect(await lib.exportClassResults(t2, c, t)).toEqual({ status: "notFound" });
    expect(await lib.exportClassResults(t1, "00000000-0000-4000-8000-000000000000", t)).toEqual({ status: "notFound" });
    expect(await lib.exportClassResults(t1, "not-a-uuid", t)).toEqual({ status: "notFound" });
    expect(usageCalls).toBe(0);
    expect(await audit()).toEqual([]);
  });

  it("exports the figures the tab shows, from Logs, counting the kinds the class counts", async () => {
    const c = await make();
    await sql("update classes set counted_inputs = '[\"text\"]' where id = $1", [c]);
    await giveClass(c, "a-p1");
    await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
    await student(c, "2", "Bob", await bindable("s2@example.com", "sub-2"));
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 5, 2)] });
    const { result, sheets } = await workbook(c);
    const rows = grid(sheets[0]);
    expect(rows[0].slice(0, 4)).toEqual(["學號", "姓名", "綁定狀態", "互動次數"]);
    // Next presses are not counted by this class, so Ann's valid interactions are her 5 typed turns.
    // 5 valid interactions is below the yellow threshold of 6; the 1 Next press is shown but not added.
    expect(rows[1]).toEqual(["1", "Ann", "已綁定", 5, 5, 1, 0, 0, 2, 2.5, "2026-12-02", "持續觀察", 0, 1]);
    expect(rows[2]).toEqual(["2", "Bob", "已綁定", 0, 0, 0, 0, 0, 0, null, null, "需要關注", 0, 1]);
    expect(result.fileName).toBe("Section A_互動統計_2026-12-13.xlsx");
    expect(grid(sheets[1])).toContainEqual(["匯出時間", "2026-12-13 09:05"]);
  });

  it("lists students who are not bound, or have no account id, blank and marked, never as zero", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
    await student(c, "2", "Unbound");
    await student(c, "3", "NoId", await bindable("s3@example.com", null));
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 3, 1)] });
    const rows = grid((await workbook(c)).sheets[0]);
    expect(rows[2]).toEqual(["2", "Unbound", "未綁定", null, null, null, null, null, null, null, null, null, null, null]);
    expect(rows[3]).toEqual(["3", "NoId", "帳號未知", null, null, null, null, null, null, null, null, null, null, null]);
  });

  describe("on one agent", () => {
    beforeEach(async () => {
      await sql("insert into agents (id, project_id, name, published_version) values ('a-own','p1','Tutor/One',1),('a-else','p1','Elsewhere',1)");
    });

    it("exports that agent's figures with its own thresholds, names it, and records which agent", async () => {
      const c = await make();
      await sql("update classes set counted_inputs = '[\"text\"]' where id = $1", [c]);
      await giveClass(c, "a-p1");
      const ann = await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
      await student(c, "2", "Bob", await bindable("s2@example.com", "sub-2"));
      await sql("insert into roster_agents (roster_id, agent_id) values ($1, 'a-own')", [ann]);
      await sql("insert into class_agent_thresholds (class_id, agent_id, red_threshold, yellow_threshold) values ($1, 'a-own', 1, 2)", [c]);
      usageAnswer = () => json({ items: [item("sub-1", "a-p1", 5, 2), item("sub-1", "a-own", 2, 1), item("sub-2", "a-own", 9, 1)] });
      const result = await lib.exportClassResults(t1, c, t, { agentId: "a-own" }, NOW);
      if (result.status !== "ok") throw new Error(result.status);
      const [table, about] = readXlsx(result.bytes).sheets;
      const rows = grid(table);
      expect(rows[0]).not.toContain("達標 Agent 數");
      // Ann's 2 turns with her own agent reach its target of 2; Bob was never given it, so his 9 are not his.
      expect(rows[1]).toEqual(["1", "Ann", "已綁定", 2, 2, 1, 0, 0, 1, 2, "2026-12-02", "已達標"]);
      expect(rows[2]).toEqual(["2", "Bob", "未指派此 agent", null, null, null, null, null, null, null, null, null]);
      expect(grid(about)).toContainEqual(["檢視範圍", "Tutor/One（Proj One）"]);
      expect(grid(about).find((row) => row[0] === "互動警示門檻")?.[1]).toContain("（此 Agent 自訂）");
      expect(result.fileName).toBe("Section A_互動統計_Tutor-One_2026-12-13.xlsx");
      expect((await audit()).at(-1)?.detail).toMatchObject({ rows: 2, ready: 1, notAssigned: 1, agent: "a-own" });
    });

    it("counts on the overview how many of a student's agents reached their own target", async () => {
      const c = await make();
      await sql("update classes set counted_inputs = '[\"text\"]' where id = $1", [c]);
      await giveClass(c, "a-p1");
      const ann = await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
      await sql("insert into roster_agents (roster_id, agent_id) values ($1, 'a-own'), ($1, 'a-p1')", [ann]);
      await sql("insert into class_agent_thresholds (class_id, agent_id, red_threshold, yellow_threshold) values ($1, 'a-own', 1, 2)", [c]);
      usageAnswer = () => json({ items: [item("sub-1", "a-p1", 5, 2), item("sub-1", "a-own", 2, 1)] });
      const rows = grid((await workbook(c)).sheets[0]);
      // a-p1 is Ann's twice, from the class and her own, and is one agent: 5 is below the class's 6, 2 reaches a-own's 2.
      expect(rows[1].slice(-3)).toEqual(["已達標", 1, 2]);
      expect((await audit()).at(-1)?.detail).not.toHaveProperty("agent");
    });

    it("exports every agent side by side, with each agent's thresholds, and records the view", async () => {
      const c = await make();
      await sql("update classes set counted_inputs = '[\"text\"]' where id = $1", [c]);
      await giveClass(c, "a-p1");
      const ann = await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
      await student(c, "2", "Bob", await bindable("s2@example.com", "sub-2"));
      await student(c, "3", "Unbound");
      await sql("insert into roster_agents (roster_id, agent_id) values ($1, 'a-own')", [ann]);
      await sql("insert into class_agent_thresholds (class_id, agent_id, red_threshold, yellow_threshold) values ($1, 'a-own', 1, 2)", [c]);
      usageAnswer = () => json({ items: [item("sub-1", "a-p1", 5, 2), item("sub-1", "a-own", 2, 1), item("sub-2", "a-own", 9, 1)] });
      const result = await lib.exportClassResults(t1, c, t, { matrix: true, agentId: "a-own" }, NOW);
      if (result.status !== "ok") throw new Error(result.status);
      const [table, about] = readXlsx(result.bytes).sheets;
      const rows = grid(table);
      expect(rows[0]).toEqual(["學號", "姓名", "綁定狀態", "Alpha（Proj One）：互動次數", "Alpha（Proj One）：互動狀態", "Tutor/One（Proj One）：互動次數", "Tutor/One（Proj One）：互動狀態", "達標 Agent 數", "指派 Agent 數"]);
      // Bob's 9 with a-own are not his: it is Ann's alone.
      expect(rows[1]).toEqual(["1", "Ann", "已綁定", 5, "持續觀察", 2, "已達標", 1, 2]);
      expect(rows[2]).toEqual(["2", "Bob", "已綁定", 0, "需要關注", null, "未指派", 0, 1]);
      expect(rows[3]).toEqual(["3", "Unbound", "未綁定", null, null, null, null, null, null]);
      const header = grid(about).findIndex((row) => row[0] === "Agent");
      expect(grid(about)[header + 1]).toEqual(["Alpha（Proj One）", "需要關注 0–2 次 · 持續觀察 3–5 次 · 已達標 6 次以上 （沿用班級門檻）", 0, 2, "0/2"]);
      expect(grid(about)[header + 2]).toEqual(["Tutor/One（Proj One）", "需要關注 0 次 · 持續觀察 1 次 · 已達標 2 次以上 （此 Agent 自訂）", 1, 1, "1/1"]);
      expect(result.fileName).toBe("Section A_互動統計_Agent 比較_2026-12-13.xlsx");
      // Counted on every agent, as the overview does, whatever agent was named beside the comparison.
      expect((await audit()).at(-1)?.detail).toEqual({ rows: 3, ready: 2, unbound: 1, noAccount: 0, noAgents: 0, notAssigned: 0, view: "matrix" });
      expect((await audit()).at(-1)?.detail).not.toHaveProperty("agent");
    });

    it("refuses an agent the class does not have, before asking Logs or recording anything", async () => {
      const c = await make();
      await giveClass(c, "a-p1");
      await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
      const other = await make(t1, "Other");
      await giveClass(other, "a-else");
      for (const agent of ["a-else", "a-own", "nope"]) expect(await lib.exportClassResults(t1, c, t, { agentId: agent }, NOW)).toEqual({ status: "badAgent" });
      // A stranger still learns nothing about the class, whichever agent they name, and no agent says a class exists.
      expect(await lib.exportClassResults(t2, c, t, { agentId: "a-p1" }, NOW)).toEqual({ status: "notFound" });
      expect(await lib.exportClassResults(t2, c, t, { agentId: "nope" }, NOW)).toEqual({ status: "notFound" });
      expect(await lib.exportClassResults(t1, "00000000-0000-4000-8000-000000000000", t, { agentId: "a-p1" }, NOW)).toEqual({ status: "notFound" });
      expect(usageCalls).toBe(0);
      expect(await audit()).toEqual([]);
    });
  });

  it("writes a name that looks like a formula as text", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", "=HYPERLINK(\"http://evil\",\"x\")", await bindable("s1@example.com", "sub-1"));
    const [sheet] = (await workbook(c)).sheets;
    expect(sheet.xml).not.toContain("<f");
    expect(sheet.cells.get("B2")).toMatchObject({ type: "string", formula: false, value: "=HYPERLINK(\"http://evil\",\"x\")" });
  });

  it("exports nothing, and records nothing, when Logs cannot say, since zeros would mean no use", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
    const failures: (() => Response | Promise<Response>)[] = [() => json({}, 500), () => json({ items: "x" }), () => { throw new Error("down"); }];
    for (const fail of failures) {
      usageAnswer = fail;
      expect(await lib.exportClassResults(t1, c, t)).toEqual({ status: "unavailable", reason: "unavailable" });
    }
    delete process.env.LOGS_SERVICE_TOKEN;
    expect(await lib.exportClassResults(t1, c, t)).toEqual({ status: "unavailable", reason: "unconfigured" });
    expect(await audit()).toEqual([]);
  });

  it("returns no file when the audit row cannot be written, since a download that is not recorded does not leave", async () => {
    const c = await make();
    await giveClass(c, "a-p1");
    await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
    const { db } = await import("../src/db/client");
    const spy = vi.spyOn(db, "insert").mockImplementation(() => {
      throw new Error("audit down");
    });
    try {
      await expect(lib.exportClassResults(t1, c, t, {}, NOW)).rejects.toThrow("audit down");
    } finally {
      spy.mockRestore();
    }
    expect(await audit()).toEqual([]);
    expect((await lib.exportClassResults(t1, c, t, {}, NOW)).status).toBe("ok");
    expect(await audit()).toHaveLength(1);
  });

  it("says so when nothing was given to the class, and the zeros are then true", async () => {
    const c = await make();
    await student(c, "1", "Ann", await bindable("s1@example.com", "sub-1"));
    const { sheets } = await workbook(c);
    expect(JSON.stringify(grid(sheets[1]))).toContain("還沒有指派 agent");
    expect(grid(sheets[0])[1].slice(3, 4)).toEqual([0]);
    expect(usageCalls).toBe(0);
    expect(await audit()).toMatchObject([
      { detail: { rows: 1, ready: 0, unbound: 0, noAccount: 0, noAgents: 1 } },
    ]);
  });

  it("is open to an administrator of any class, and to the class's teacher, and records who and how many, never a name", async () => {
    const c = await make(t1, "Other's class");
    await giveClass(c, "a-p1");
    await student(c, "1", "Secret Ann", await bindable("s1@example.com", "sub-1"));
    await student(c, "2", "Secret Bob");
    usageAnswer = () => json({ items: [item("sub-1", "a-p1", 3, 1)] });
    await workbook(c, admin);
    await workbook(c, t1);
    const events = await audit();
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.actor)).toEqual(["a@example.com", "t1@example.com"]);
    expect(events[0]).toMatchObject({ action: "class.results_export", target_type: "class", target_id: c, detail: { rows: 2, ready: 1, unbound: 1, noAccount: 0 } });
    expect(JSON.stringify(events)).not.toContain("Secret");
    expect(JSON.stringify(events)).not.toContain("sub-1");
  });
});
