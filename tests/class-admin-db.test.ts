// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/class-code", async (original) => {
  const real = await original<typeof import("../src/lib/class-code")>();
  return { ...real, newClassCode: vi.fn(real.newClassCode) };
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("class administration", () => {
  let admin_: typeof import("../src/lib/class-admin");
  let lib: typeof import("../src/lib/classes");
  let newClassCode: ReturnType<typeof vi.fn>;
  let realNewClassCode: () => string;
  let CLASS_CODE_PATTERN: RegExp;
  let ForbiddenError: typeof import("../src/lib/forbidden").ForbiddenError;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t@example.com", isAdmin: false };
  const other = { email: "o@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const settings = { name: "Section A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text", "next_button", "touch", "attachment"] as never };
  const audit = async (action: string) => (await sql("select actor, detail from audit_events where action = $1 order by id", [action])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    admin_ = await import("../src/lib/class-admin");
    lib = await import("../src/lib/classes");
    ForbiddenError = (await import("../src/lib/forbidden")).ForbiddenError;
    const codes = await import("../src/lib/class-code");
    newClassCode = codes.newClassCode as never;
    realNewClassCode = (await vi.importActual<typeof import("../src/lib/class-code")>("../src/lib/class-code")).newClassCode;
    CLASS_CODE_PATTERN = codes.CLASS_CODE_PATTERN;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events restart identity cascade");
    await sql("insert into users (email) values ('t@example.com'), ('o@example.com'), ('a@example.com')");
    vi.mocked(newClassCode).mockReset().mockImplementation(realNewClassCode);
  });

  afterAll(async () => {
    await end();
  });

  const make = async (name = "Section A") => (await lib.createClass(teacher, name)).id;

  describe("settings", () => {
    // The default lives twice, in the migration and in the code. A new class takes the database's, so they must agree.
    it("gives a new class the counted inputs the code names as the default, and only inputs a student chooses", async () => {
      const { DEFAULT_COUNTED_INPUTS, CLASS_INPUT_KINDS } = await import("../src/lib/class-settings");
      const id = await make();
      expect((await lib.getClass(teacher, id))?.countedInputs).toEqual([...DEFAULT_COUNTED_INPUTS]);
      expect(DEFAULT_COUNTED_INPUTS).toEqual([...CLASS_INPUT_KINDS]);
      const stored = (await sql("select counted_inputs from classes where id = $1", [id])).rows[0].counted_inputs as string[];
      expect(stored).not.toContain("next_step");
      expect(stored).not.toContain("timeout");
    });

    it("stores every field and reads it back through getClass", async () => {
      const id = await make();
      const input = { name: "Renamed", redThreshold: 2, yellowThreshold: 9, statsFrom: "2026-02-01", statsTo: "2026-06-30", countedInputs: ["text", "touch"] as never };
      expect((await admin_.updateClassSettings(teacher, id, input)).changed.sort()).toEqual(["countedInputs", "name", "redThreshold", "statsFrom", "statsTo", "yellowThreshold"]);
      const row = await lib.getClass(teacher, id);
      expect(row).toMatchObject({ name: "Renamed", redThreshold: 2, yellowThreshold: 9, statsFrom: "2026-02-01", statsTo: "2026-06-30", countedInputs: ["text", "touch"] });
    });

    it("reports and records only what changed, and writes nothing when nothing did", async () => {
      const id = await make();
      expect((await admin_.updateClassSettings(teacher, id, settings)).changed).toEqual([]);
      expect(await audit("class.update")).toEqual([]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, redThreshold: 1 })).changed).toEqual(["redThreshold"]);
      expect(await audit("class.update")).toEqual([{ actor: "t@example.com", detail: { changed: ["redThreshold"] } }]);
    });

    it("keeps names and dates out of the audit record", async () => {
      const id = await make();
      await admin_.updateClassSettings(teacher, id, { ...settings, name: "Secret Name", statsFrom: "2026-01-01" });
      expect(JSON.stringify(await audit("class.update"))).not.toMatch(/Secret|2026-01-01/);
    });

    it("refuses a class the person does not teach as if it did not exist, and changes nothing", async () => {
      const id = await make();
      await expect(admin_.updateClassSettings(other, id, { ...settings, name: "Hijacked" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(admin_.updateClassSettings(other, "00000000-0000-0000-0000-000000000000", settings)).rejects.toBeInstanceOf(ForbiddenError);
      expect((await lib.getClass(teacher, id))?.name).toBe("Section A");
      expect(await audit("class.update")).toEqual([]);
    });

    it("lets an administrator change a class they do not teach", async () => {
      const id = await make();
      await admin_.updateClassSettings(admin, id, { ...settings, name: "By admin" });
      expect((await lib.getClass(teacher, id))?.name).toBe("By admin");
      expect((await audit("class.update"))[0].actor).toBe("a@example.com");
    });

    it("lets the database refuse what validation would, so a bypass cannot store it", async () => {
      const id = await make();
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, redThreshold: 5, yellowThreshold: 4 })).rejects.toThrow();
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, statsFrom: "2026-03-02", statsTo: "2026-03-01" })).rejects.toThrow();
      expect(await lib.getClass(teacher, id)).toMatchObject({ redThreshold: 3, yellowThreshold: 6, statsFrom: null });
    });

    it("refuses an archived class and leaves it as it was", async () => {
      const id = await make();
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, name: "Late" })).rejects.toThrow("班級已封存");
      expect((await lib.getClass(teacher, id))?.name).toBe("Section A");
    });
  });

  describe("per-agent thresholds", () => {
    let stats: typeof import("../src/lib/class-stats-agents");

    beforeAll(async () => {
      stats = await import("../src/lib/class-stats-agents");
    });

    beforeEach(async () => {
      await sql("truncate organizations, agents restart identity cascade");
      await sql("insert into organizations (id, name) values ('o1','Org One')");
      await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true)");
      await sql("insert into agents (id, project_id, name, published_version) values ('a-class','p1','Alpha',1),('a-own','p1','Beta',1),('a-gone','p1','Gamma',1),('a-else','p1','Delta',1)");
    });

    const stored = async (classId: string) =>
      (await sql("select agent_id, red_threshold, yellow_threshold from class_agent_thresholds where class_id = $1 order by agent_id", [classId])).rows.map((row) => [row.agent_id, row.red_threshold, row.yellow_threshold]);

    async function classWithAgents() {
      const id = await make();
      await sql("insert into class_agents (class_id, agent_id) values ($1, 'a-class')", [id]);
      const r1 = (await sql("insert into roster (class_id, student_no, name, invite_hash) values ($1, '1', 'S1', md5('x1')) returning id", [id])).rows[0].id;
      const r2 = (await sql("insert into roster (class_id, student_no, name, invite_hash, removed_at) values ($1, '2', 'S2', md5('x2'), now()) returning id", [id])).rows[0].id;
      await sql("insert into roster_agents (roster_id, agent_id) values ($1, 'a-own'), ($1, 'a-class'), ($2, 'a-gone')", [r1, r2]);
      return id;
    }

    it("lists the class's agents and the ones of students still on the roster, once each", async () => {
      const id = await classWithAgents();
      expect(await stats.listStatsAgents(teacher, id)).toEqual([
        { id: "a-class", name: "Alpha", projectName: "Proj One", classWide: true, students: 1, thresholds: null },
        { id: "a-own", name: "Beta", projectName: "Proj One", classWide: false, students: 1, thresholds: null },
      ]);
      await expect(stats.listStatsAgents(other, id)).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("stores them, reads them back, replaces them as a whole, and records the change without values", async () => {
      const id = await classWithAgents();
      const own = [{ agentId: "a-own", redThreshold: 1, yellowThreshold: 2 }, { agentId: "a-class", redThreshold: 0, yellowThreshold: 9 }];
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: own })).changed).toEqual(["agentThresholds"]);
      expect(await stored(id)).toEqual([["a-class", 0, 9], ["a-own", 1, 2]]);
      expect((await stats.listStatsAgents(teacher, id)).map((agent) => agent.thresholds)).toEqual([{ redThreshold: 0, yellowThreshold: 9 }, { redThreshold: 1, yellowThreshold: 2 }]);
      // The same set in another order is no change.
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [...own].reverse() })).changed).toEqual([]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [own[0]] })).changed).toEqual(["agentThresholds"]);
      expect(await stored(id)).toEqual([["a-own", 1, 2]]);
      expect(await audit("class.update")).toEqual([
        { actor: "t@example.com", detail: { changed: ["agentThresholds"] } },
        { actor: "t@example.com", detail: { changed: ["agentThresholds"] } },
      ]);
    });

    it("leaves them alone when the page sends none, and clears them when it sends an empty list", async () => {
      const id = await classWithAgents();
      await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [{ agentId: "a-own", redThreshold: 1, yellowThreshold: 2 }] });
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, redThreshold: 2 })).changed).toEqual(["redThreshold"]);
      expect(await stored(id)).toEqual([["a-own", 1, 2]]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, redThreshold: 2, agentThresholds: [] })).changed).toEqual(["agentThresholds"]);
      expect(await stored(id)).toEqual([]);
    });

    it("refuses an agent the class does not have, including one of a removed student, and changes nothing", async () => {
      const id = await classWithAgents();
      for (const agentId of ["a-gone", "a-else", "nope"]) {
        await expect(admin_.updateClassSettings(teacher, id, { ...settings, name: "Changed", agentThresholds: [{ agentId, redThreshold: 1, yellowThreshold: 2 }] })).rejects.toThrow("有 Agent 已不在這個班級，請重新整理後再儲存");
      }
      expect(await stored(id)).toEqual([]);
      expect((await lib.getClass(teacher, id))?.name).toBe("Section A");
    });

    it("sees a change of values alone, and an agent swapped for another", async () => {
      const id = await classWithAgents();
      await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [{ agentId: "a-own", redThreshold: 1, yellowThreshold: 2 }] });
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [{ agentId: "a-own", redThreshold: 1, yellowThreshold: 3 }] })).changed).toEqual(["agentThresholds"]);
      expect(await stored(id)).toEqual([["a-own", 1, 3]]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [{ agentId: "a-own", redThreshold: 0, yellowThreshold: 3 }] })).changed).toEqual(["agentThresholds"]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [{ agentId: "a-class", redThreshold: 0, yellowThreshold: 3 }] })).changed).toEqual(["agentThresholds"]);
      expect(await stored(id)).toEqual([["a-class", 0, 3]]);
    });

    it("drops an agent's thresholds when it leaves the class, so they do not come back when it is given again", async () => {
      const classAgentsLib = await import("../src/lib/class-agents");
      const studentAgents = await import("../src/lib/class-student-agents");
      const roster = await import("../src/lib/roster");
      const id = await classWithAgents();
      const [r1] = (await sql("select id from roster where class_id = $1 and removed_at is null", [id])).rows.map((row) => String(row.id));
      const keep = [{ agentId: "a-class", redThreshold: 1, yellowThreshold: 2 }, { agentId: "a-own", redThreshold: 3, yellowThreshold: 4 }];
      await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: keep });
      // a-class is also r1's own, so taking it from the class leaves it covered and keeps its thresholds.
      await classAgentsLib.unassignAgent(teacher, id, "a-class");
      expect(await stored(id)).toEqual([["a-class", 1, 2], ["a-own", 3, 4]]);
      await studentAgents.unassignStudentAgents(teacher, id, [r1], "a-own");
      expect(await stored(id)).toEqual([["a-class", 1, 2]]);
      await roster.removeStudent(teacher, id, r1);
      expect(await stored(id)).toEqual([]);
    });

    it("does not call a left-over row of an agent the class no longer has a change of the teacher's", async () => {
      const id = await classWithAgents();
      await sql("insert into class_agent_thresholds (class_id, agent_id, red_threshold, yellow_threshold) values ($1, 'a-gone', 1, 2)", [id]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [] })).changed).toEqual([]);
      expect(await audit("class.update")).toEqual([]);
      expect((await stats.listStatsAgents(teacher, id)).every((agent) => agent.thresholds === null)).toBe(true);
    });

    it("lets the database refuse thresholds out of order", async () => {
      const id = await classWithAgents();
      await expect(sql("insert into class_agent_thresholds (class_id, agent_id, red_threshold, yellow_threshold) values ($1, 'a-own', 5, 4)", [id])).rejects.toThrow(/class_agent_thresholds_ordered/);
      await expect(sql("insert into class_agent_thresholds (class_id, agent_id, red_threshold, yellow_threshold) values ($1, 'a-own', -1, 4)", [id])).rejects.toThrow(/class_agent_thresholds_ordered/);
    });

    it("refuses an archived class", async () => {
      const id = await classWithAgents();
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, agentThresholds: [{ agentId: "a-own", redThreshold: 1, yellowThreshold: 2 }] })).rejects.toThrow("班級已封存");
      expect(await stored(id)).toEqual([]);
    });
  });

  describe("class code", () => {
    it("draws a new code, the old one is gone, and it is recorded without either code", async () => {
      const id = await make();
      const before = (await lib.getClass(teacher, id))!.classCode;
      const { classCode } = await admin_.resetClassCode(teacher, id);
      expect(classCode).toMatch(CLASS_CODE_PATTERN);
      expect(classCode).not.toBe(before);
      expect((await lib.getClass(teacher, id))!.classCode).toBe(classCode);
      expect((await sql("select count(*)::int as n from classes where class_code = $1", [before])).rows[0].n).toBe(0);
      expect(JSON.stringify(await audit("class.reset_code"))).not.toContain(before);
      expect(await audit("class.reset_code")).toEqual([{ actor: "t@example.com", detail: {} }]);
    });

    it("draws again when the code is taken, and gives up after five collisions without changing the class", async () => {
      const id = await make();
      const taken = (await lib.getClass(teacher, await make("Second")))!.classCode;
      const before = (await lib.getClass(teacher, id))!.classCode;
      const draw = vi.mocked(newClassCode);
      draw.mockReturnValueOnce(taken).mockReturnValueOnce(taken).mockReturnValueOnce("NEWCDE");
      expect((await admin_.resetClassCode(teacher, id)).classCode).toBe("NEWCDE");
      draw.mockReset().mockReturnValue(taken);
      await expect(admin_.resetClassCode(teacher, id)).rejects.toThrow("無法產生班級代碼");
      expect((await lib.getClass(teacher, id))!.classCode).toBe("NEWCDE");
      expect(before).not.toBe("NEWCDE");
    });

    it("is refused for a stranger and for an archived class", async () => {
      const id = await make();
      const before = (await lib.getClass(teacher, id))!.classCode;
      await expect(admin_.resetClassCode(other, id)).rejects.toBeInstanceOf(ForbiddenError);
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.resetClassCode(teacher, id)).rejects.toThrow("班級已封存");
      expect((await lib.getClass(teacher, id))!.classCode).toBe(before);
      expect(await audit("class.reset_code")).toEqual([]);
    });
  });

  describe("archive", () => {
    it("moves a class between the active and the archived list, and restoring brings it back", async () => {
      const id = await make();
      expect(await admin_.setClassArchived(teacher, id, true)).toEqual({ changed: true });
      expect((await lib.listClasses(teacher, "mine")).map((c) => c.id)).toEqual([]);
      expect((await lib.listClasses(teacher, "mine", "archived")).map((c) => c.id)).toEqual([id]);
      expect(await admin_.setClassArchived(teacher, id, false)).toEqual({ changed: true });
      expect((await lib.listClasses(teacher, "mine")).map((c) => c.id)).toEqual([id]);
      expect(await lib.listClasses(teacher, "mine", "archived")).toEqual([]);
      expect((await sql("select action from audit_events where action in ('class.archive','class.restore') order by id")).rows.map((r) => r.action)).toEqual(["class.archive", "class.restore"]);
    });

    it("does nothing, and records nothing, when the class is already in that state", async () => {
      const id = await make();
      expect(await admin_.setClassArchived(teacher, id, false)).toEqual({ changed: false });
      await admin_.setClassArchived(teacher, id, true);
      expect(await admin_.setClassArchived(teacher, id, true)).toEqual({ changed: false });
      expect(await audit("class.archive")).toHaveLength(1);
      expect(await audit("class.restore")).toEqual([]);
    });

    it("is refused for a stranger, who also cannot see it among the archived", async () => {
      const id = await make();
      await expect(admin_.setClassArchived(other, id, true)).rejects.toBeInstanceOf(ForbiddenError);
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.setClassArchived(other, id, false)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await lib.listClasses(other, "mine", "archived")).toEqual([]);
      expect((await lib.listClasses(admin, "all", "archived")).map((c) => c.id)).toEqual([id]);
      expect(await lib.listClasses(admin, "mine", "archived")).toEqual([]);
    });

    it("keeps the roster and the code of an archived class", async () => {
      const id = await make();
      await sql("insert into roster (class_id, student_no, name, invite_hash) values ($1, '1', 'A', 'h-a')", [id]);
      const code = (await lib.getClass(teacher, id))!.classCode;
      await admin_.setClassArchived(teacher, id, true);
      expect(await lib.getClass(teacher, id)).toMatchObject({ classCode: code, students: 1 });
    });
  });

  // Another connection holds an uncommitted change to the class row while the call starts. A call that locks the row
  // waits for it and then sees the committed state; one that does not has already read the old state and acts on it.
  it("waits for a change in progress and acts on the state after it, not the one it started from", async () => {
    const id = await make();
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("update classes set archived_at = now() where id = $1", [id]);
      const pending = admin_.setClassArchived(teacher, id, true);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await pending).toEqual({ changed: false });
      expect(await audit("class.archive")).toEqual([]);
    } finally {
      conn.release();
      await holder.end();
    }
  });

  it("does the same for a settings change: it is refused once the class has been archived meanwhile", async () => {
    const id = await make();
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("update classes set archived_at = now() where id = $1", [id]);
      const pending = admin_.updateClassSettings(teacher, id, { ...settings, name: "Too late" });
      const outcome = pending.then(() => "done", (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await outcome).toContain("班級已封存");
      expect((await sql("select name from classes where id = $1", [id])).rows[0].name).toBe("Section A");
    } finally {
      conn.release();
      await holder.end();
    }
  });
});
