// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("agents of single students", () => {
  let lib: typeof import("../src/lib/class-student-agents");
  let classes: typeof import("../src/lib/classes");
  let admin_: typeof import("../src/lib/class-admin");
  let classAgents: typeof import("../src/lib/class-agents");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  // t1 has a role in project p1, t3 in an organization that holds no agent.
  const t1 = { email: "t1@example.com", isAdmin: false };
  const t3 = { email: "t3@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const audit = async (action: string) => (await sql("select actor, detail from audit_events where action = $1 order by id", [action])).rows;
  const own = async (viewer: typeof t1, classId: string) => (await lib.listStudentAgents(viewer, classId)).map((r) => `${r.rosterId}:${r.agentId}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/class-student-agents");
    classes = await import("../src/lib/classes");
    admin_ = await import("../src/lib/class-admin");
    classAgents = await import("../src/lib/class-agents");
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('t2@example.com',false),('t3@example.com',false),('a@example.com',true)");
    await sql("insert into organizations (id, name) values ('o1','Org One'),('o2','Org Two'),('o3','Org Three')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true),('p2','o2','Proj Two',true),('p3','o2','Proj Three',false)");
    await sql("insert into memberships (user_email, project_id, role) values ('t1@example.com','p1','viewer')");
    await sql("insert into memberships (user_email, organization_id, role) values ('t2@example.com','o2','viewer'),('t3@example.com','o3','viewer')");
    await sql(`insert into agents (id, project_id, name, published_version, archived_at) values
      ('a-p1','p1','Alpha',1,null),('a-p1-b','p1','Bravo',1,null),('a-p2','p2','Charlie',2,null),
      ('a-draft','p1','Draft',null,null),('a-old','p1','Old',1,now()),('a-p3','p3','Delta',1,null)`);
  });

  afterAll(async () => {
    await end();
  });

  const make = async (owner = t1) => (await classes.createClass(owner, "Section A")).id;
  const student = async (classId: string, no: string, name = `Student ${no}`) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash) values ($1,$2,$3, md5($4::text)) returning id", [classId, no, name, `${classId}:${no}`])).rows[0].id);

  describe("assigning", () => {
    it("gives an agent to the chosen students only, and lists it with their id", async () => {
      const c = await make();
      const [s1, s2, s3] = [await student(c, "1"), await student(c, "2"), await student(c, "3")];
      expect(await lib.assignStudentAgents(t1, c, [s1, s3], "a-p1")).toEqual({ added: 2 });
      expect((await own(t1, c)).sort()).toEqual([`${s1}:a-p1`, `${s3}:a-p1`].sort());
      expect(await own(t1, c)).not.toContain(`${s2}:a-p1`);
    });

    it("leaves students who already have it as they are, and writes nothing when no one is new", async () => {
      const c = await make();
      const [s1, s2] = [await student(c, "1"), await student(c, "2")];
      await lib.assignStudentAgents(t1, c, [s1], "a-p1");
      expect(await lib.assignStudentAgents(t1, c, [s1, s2], "a-p1")).toEqual({ added: 1 });
      expect(await lib.assignStudentAgents(t1, c, [s1, s2], "a-p1")).toEqual({ added: 0 });
      expect(await audit("roster.agent_add")).toHaveLength(2);
    });

    it("counts a student named twice once", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      expect(await lib.assignStudentAgents(t1, c, [s1, s1], "a-p1")).toEqual({ added: 1 });
    });

    it("keeps the audit event to the agent and counts, never who", async () => {
      const c = await make();
      const [s1, s2] = [await student(c, "41200001", "Secret Name"), await student(c, "41200002")];
      await lib.assignStudentAgents(t1, c, [s1, s2], "a-p1");
      const events = await audit("roster.agent_add");
      expect(events).toEqual([{ actor: "t1@example.com", detail: { agent: "a-p1", students: 2, added: 2 } }]);
      const text = JSON.stringify((await sql("select * from audit_events")).rows);
      expect(text).not.toContain("Secret Name");
      expect(text).not.toContain("41200001");
      expect(text).not.toContain(s1);
    });

    it("is all or nothing: one student who is not in this class refuses the whole change", async () => {
      const c = await make();
      const other = await make();
      const [mine, theirs] = [await student(c, "1"), await student(other, "1")];
      await expect(lib.assignStudentAgents(t1, c, [mine, theirs], "a-p1")).rejects.toThrow("找不到選取的學生");
      expect(await own(t1, c)).toEqual([]);
      expect(await audit("roster.agent_add")).toEqual([]);
    });

    it("refuses a student who was removed, and one that does not exist, with the same message", async () => {
      const c = await make();
      const gone = await student(c, "1");
      await sql("update roster set removed_at = now() where id = $1", [gone]);
      await expect(lib.assignStudentAgents(t1, c, [gone], "a-p1")).rejects.toThrow("找不到選取的學生");
      await expect(lib.assignStudentAgents(t1, c, ["99999999-9999-4999-8999-999999999999"], "a-p1")).rejects.toThrow("找不到選取的學生");
    });

    it("applies the rules of the whole class to the agent: usable, and in a project the person has a role in", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      for (const agent of ["a-draft", "a-old", "a-p3", "a-p2", "nope"]) {
        await expect(lib.assignStudentAgents(t1, c, [s1], agent)).rejects.toThrow(/找不到這個 Agent|請選擇/);
      }
      await expect(lib.assignStudentAgents(t1, c, [s1], "a-p1")).resolves.toEqual({ added: 1 });
      // An administrator is not limited to their own projects.
      await expect(lib.assignStudentAgents(admin, c, [s1], "a-p2")).resolves.toEqual({ added: 1 });
    });

    it("refuses with nobody chosen and with too many, before touching the database", async () => {
      const c = await make();
      await expect(lib.assignStudentAgents(t1, c, [], "a-p1")).rejects.toThrow("請先選擇學生");
      await expect(lib.assignStudentAgents(t1, c, ["x"], "a-p1")).rejects.toThrow("找不到選取的學生");
    });

    it("is refused to someone who does not teach the class, as if it did not exist", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      await expect(lib.assignStudentAgents(t3, c, [s1], "a-p1")).rejects.toThrow();
      await expect(lib.unassignStudentAgents(t3, c, [s1], "a-p1")).rejects.toThrow();
      await expect(lib.listStudentAgents(t3, c)).rejects.toThrow();
      expect(await own(t1, c)).toEqual([]);
    });

    it("lets a co-teacher change what the owner gave, whatever their own roles", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      await sql("insert into class_teachers (class_id, teacher_email) values ($1, 't3@example.com')", [c]);
      await lib.assignStudentAgents(t1, c, [s1], "a-p1");
      expect(await lib.unassignStudentAgents(t3, c, [s1], "a-p1")).toEqual({ removed: 1 });
    });

    it("refuses an archived class and still lists what was given", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      await lib.assignStudentAgents(t1, c, [s1], "a-p1");
      await admin_.setClassArchived(t1, c, true);
      await expect(lib.assignStudentAgents(t1, c, [s1], "a-p1-b")).rejects.toThrow("班級已封存");
      await expect(lib.unassignStudentAgents(t1, c, [s1], "a-p1")).rejects.toThrow("班級已封存");
      expect(await own(t1, c)).toEqual([`${s1}:a-p1`]);
    });
  });

  describe("taking away", () => {
    it("removes the agent from the chosen students only, and touches nothing else", async () => {
      const c = await make();
      const [s1, s2] = [await student(c, "1"), await student(c, "2")];
      await classAgents.assignAgent(t1, c, "a-p1");
      await lib.assignStudentAgents(t1, c, [s1, s2], "a-p1-b");
      await lib.assignStudentAgents(t1, c, [s1], "a-p1");
      expect(await lib.unassignStudentAgents(t1, c, [s1], "a-p1-b")).toEqual({ removed: 1 });
      expect((await own(t1, c)).sort()).toEqual([`${s1}:a-p1`, `${s2}:a-p1-b`].sort());
      // The class's own agent is not a student's, and is still the class's.
      expect((await classAgents.listAssignedAgents(t1, c)).map((a) => a.id)).toEqual(["a-p1"]);
      expect(await audit("roster.agent_remove")).toEqual([{ actor: "t1@example.com", detail: { agent: "a-p1-b", students: 1, removed: 1 } }]);
    });

    it("writes no event when no one had it", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      expect(await lib.unassignStudentAgents(t1, c, [s1], "a-p1")).toEqual({ removed: 0 });
      expect(await audit("roster.agent_remove")).toEqual([]);
    });

    // The ids come from the browser. A student of another class must never be reachable through this class.
    it("cannot reach a student of another class, even one the person teaches", async () => {
      const c = await make();
      const other = await make();
      const theirs = await student(other, "1");
      await lib.assignStudentAgents(t1, other, [theirs], "a-p1");
      await expect(lib.unassignStudentAgents(t1, c, [theirs], "a-p1")).rejects.toThrow("找不到選取的學生");
      expect(await own(t1, other)).toEqual([`${theirs}:a-p1`]);
    });
  });

  describe("listing", () => {
    it("hides students who were removed, and says which agents can no longer be used", async () => {
      const c = await make();
      const [s1, s2] = [await student(c, "1"), await student(c, "2")];
      await lib.assignStudentAgents(t1, c, [s1, s2], "a-p1");
      await sql("update roster set removed_at = now() where id = $1", [s2]);
      await sql("update agents set archived_at = now() where id = 'a-p1'");
      expect(await lib.listStudentAgents(t1, c)).toEqual([{ rosterId: s1, agentId: "a-p1", name: "Alpha", problem: "archived" }]);
    });

    it("goes with the roster row when that is deleted", async () => {
      const c = await make();
      const s1 = await student(c, "1");
      await lib.assignStudentAgents(t1, c, [s1], "a-p1");
      await sql("delete from roster where id = $1", [s1]);
      expect((await sql("select count(*)::int as n from roster_agents")).rows[0].n).toBe(0);
    });
  });

  // The class row is locked while the archived state is read. Another connection archives the class and has not
  // committed: a call that does not lock reads "not archived" and then writes into an archived class.
  it("waits for an archive in progress and then refuses", async () => {
    const c = await make();
    const s1 = await student(c, "1");
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("update classes set archived_at = now() where id = $1", [c]);
      const pending = lib.assignStudentAgents(t1, c, [s1], "a-p1").then(() => "added", (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await pending).toBe("班級已封存，不能修改 Agent");
      expect(await own(t1, c)).toEqual([]);
    } finally {
      conn.release();
      await holder.end();
    }
  });
});
