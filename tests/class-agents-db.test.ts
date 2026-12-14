// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("class agents", () => {
  let lib: typeof import("../src/lib/class-agents");
  let classes: typeof import("../src/lib/classes");
  let admin_: typeof import("../src/lib/class-admin");
  let ForbiddenError: typeof import("../src/lib/forbidden").ForbiddenError;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  // t1 has a role in project p1 directly, t2 in organization o2 (so in p2 and p3), t3 in nothing.
  const t1 = { email: "t1@example.com", isAdmin: false };
  const t2 = { email: "t2@example.com", isAdmin: false };
  const t3 = { email: "t3@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const stranger = { email: "s@example.com", isAdmin: false };
  const ids = async (viewer: typeof t1, classId: string) => (await lib.listAssignableAgents(viewer, classId)).map((a) => a.id);
  const assigned = async (viewer: typeof t1, classId: string) => (await lib.listAssignedAgents(viewer, classId)).map((a) => a.id);
  const audit = async (action: string) => (await sql("select actor, detail from audit_events where action = $1 order by id", [action])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/class-agents");
    classes = await import("../src/lib/classes");
    admin_ = await import("../src/lib/class-admin");
    ForbiddenError = (await import("../src/lib/forbidden")).ForbiddenError;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('t2@example.com',false),('t3@example.com',false),('a@example.com',true),('s@example.com',false)");
    await sql("insert into organizations (id, name) values ('o1','Org One'),('o2','Org Two')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true),('p1b','o1','Proj One B',true),('p2','o2','Proj Two',true),('p3','o2','Proj Three',false)");
    await sql("insert into memberships (user_email, project_id, role) values ('t1@example.com','p1','viewer')");
    await sql("insert into memberships (user_email, organization_id, role) values ('t2@example.com','o2','viewer')");
    // A membership of t3 exists only so t3 may teach; it gives no project.
    await sql("insert into organizations (id, name) values ('o3','Org Three')");
    await sql("insert into memberships (user_email, organization_id, role) values ('t3@example.com','o3','viewer')");
    await sql(`insert into agents (id, project_id, name, published_version, archived_at) values
      ('a-p1','p1','Alpha',1,null),
      ('a-p1b','p1b','Bravo',1,null),
      ('a-p2','p2','Charlie',2,null),
      ('a-p2-draft','p2','Draft',null,null),
      ('a-p2-old','p2','Old',1,now()),
      ('a-p3','p3','Delta',1,null)`);
  });

  afterAll(async () => {
    await end();
  });

  const make = async (owner = t1) => (await classes.createClass(owner, "Section A")).id;

  describe("what can be assigned", () => {
    it("is the published, unarchived agents of the projects the person has a role in, by project or by organization", async () => {
      const c1 = await make(t1);
      expect(await ids(t1, c1)).toEqual(["a-p1"]);
      const c2 = await make(t2);
      // t2 reaches Proj Two through the organization; Proj Three is inactive and Draft and Old are not usable.
      expect(await ids(t2, c2)).toEqual(["a-p2"]);
    });

    it("shows a person with no project role nothing, and an administrator every usable agent", async () => {
      expect(await ids(t3, await make(t3))).toEqual([]);
      expect(await ids(admin, await make(t1))).toEqual(["a-p1", "a-p1b", "a-p2"]);
    });

    it("does not offer what the class already has, and names the organization and project", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      expect(await ids(t1, id)).toEqual([]);
      const c2 = await make(t2);
      expect(await lib.listAssignableAgents(t2, c2)).toEqual([{ id: "a-p2", name: "Charlie", projectName: "Proj Two", organizationName: "Org Two", projectId: "p2", organizationId: "o2" }]);
    });

    it("lists in organization, project, then agent name order", async () => {
      await sql("insert into agents (id, project_id, name, published_version) values ('a-p1-z','p1','Zulu',1),('a-p1-a','p1','Able',1)");
      expect(await ids(admin, await make())).toEqual(["a-p1-a", "a-p1", "a-p1-z", "a-p1b", "a-p2"]);
    });
  });

  describe("assigning", () => {
    it("adds an agent and records which one, and the class lists it as usable", async () => {
      const id = await make();
      expect(await lib.assignAgent(t1, id, "a-p1")).toEqual({ added: true });
      expect(await lib.listAssignedAgents(t1, id)).toEqual([{ id: "a-p1", name: "Alpha", projectName: "Proj One", organizationName: "Org One", projectId: "p1", organizationId: "o1", problem: null }]);
      expect(await audit("class.agent_add")).toEqual([{ actor: "t1@example.com", detail: { agent: "a-p1" } }]);
    });

    it("refuses an agent outside the person's projects, an unpublished, an archived one, one in an inactive project, and one that does not exist, with one message", async () => {
      const id = await make();
      const messages: string[] = [];
      for (const agent of ["a-p1b", "a-p2", "a-p2-draft", "a-p2-old", "a-p3", "nope"]) {
        await lib.assignAgent(t1, id, agent).catch((error: Error) => messages.push(error.message));
      }
      // Draft, Old and Delta are in projects t1 has no role in, so they are refused for that reason first; use t2 for the rest.
      const c2 = await make(t2);
      for (const agent of ["a-p2-draft", "a-p2-old", "a-p3"]) await lib.assignAgent(t2, c2, agent).catch((error: Error) => messages.push(error.message));
      expect(messages).toEqual(Array(9).fill("找不到這個 Agent，或它還不能指派給班級"));
      expect(await assigned(t1, id)).toEqual([]);
      expect(await assigned(t2, c2)).toEqual([]);
      expect(await audit("class.agent_add")).toEqual([]);
    });

    it("lets an administrator assign any usable agent, but still not an unpublished one", async () => {
      const id = await make();
      expect((await lib.assignAgent(admin, id, "a-p2")).added).toBe(true);
      await expect(lib.assignAgent(admin, id, "a-p2-draft")).rejects.toThrow("找不到這個 Agent");
    });

    it("does nothing, and records nothing, for an agent the class already has", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      expect(await lib.assignAgent(t1, id, "a-p1")).toEqual({ added: false });
      expect(await audit("class.agent_add")).toHaveLength(1);
    });

    it("refuses an empty or oversized id before looking anything up", async () => {
      const id = await make();
      await expect(lib.assignAgent(t1, id, "  ")).rejects.toThrow("請選擇要指派的 Agent");
      await expect(lib.assignAgent(t1, id, "x".repeat(101))).rejects.toThrow("請選擇要指派的 Agent");
    });

    it("lets a co-teacher who has no role in the project use and remove what a colleague added, but not add from it", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      await sql("insert into class_teachers (class_id, teacher_email) values ($1, 't3@example.com')", [id]);
      expect(await assigned(t3, id)).toEqual(["a-p1"]);
      expect(await ids(t3, id)).toEqual([]);
      await expect(lib.assignAgent(t3, id, "a-p1b")).rejects.toThrow("找不到這個 Agent");
      expect(await lib.unassignAgent(t3, id, "a-p1")).toEqual({ removed: true });
    });
  });

  describe("after the situation changes", () => {
    it("keeps an assigned agent when the person later loses their role, and still lists it as usable", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      await sql("delete from memberships where user_email = 't1@example.com'");
      expect(await assigned(t1, id)).toEqual(["a-p1"]);
      expect(await ids(t1, id)).toEqual([]);
    });

    it("marks an agent that was archived, unpublished or put in an inactive project, and unmarks it when it is fixed", async () => {
      const id = await make(admin);
      for (const agent of ["a-p1", "a-p1b", "a-p2"]) await lib.assignAgent(admin, id, agent);
      await sql("update agents set archived_at = now() where id = 'a-p1'");
      await sql("update agents set published_version = null where id = 'a-p1b'");
      await sql("update projects set active = false where id = 'p2'");
      const problems = Object.fromEntries((await lib.listAssignedAgents(admin, id)).map((a) => [a.id, a.problem]));
      expect(problems).toEqual({ "a-p1": "archived", "a-p1b": "unpublished", "a-p2": "projectInactive" });
      await sql("update agents set archived_at = null where id = 'a-p1'");
      expect((await lib.listAssignedAgents(admin, id)).find((a) => a.id === "a-p1")?.problem).toBeNull();
    });

    it("keeps the agent row when the class is deleted, and the class rows when an agent is archived", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      await sql("update agents set archived_at = now() where id = 'a-p1'");
      expect(await assigned(t1, id)).toEqual(["a-p1"]);
      await sql("delete from classes where id = $1", [id]);
      expect((await sql("select count(*)::int as n from agents where id = 'a-p1'")).rows[0].n).toBe(1);
      expect((await sql("select count(*)::int as n from class_agents")).rows[0].n).toBe(0);
    });
  });

  describe("unassigning", () => {
    it("removes the agent and records it; removing one the class does not have changes nothing", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      expect(await lib.unassignAgent(t1, id, "a-p1")).toEqual({ removed: true });
      expect(await assigned(t1, id)).toEqual([]);
      expect(await lib.unassignAgent(t1, id, "a-p1")).toEqual({ removed: false });
      expect(await audit("class.agent_remove")).toEqual([{ actor: "t1@example.com", detail: { agent: "a-p1" } }]);
    });

    it("can remove an agent that is archived, which the class could no longer use", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      await sql("update agents set archived_at = now() where id = 'a-p1'");
      expect(await lib.unassignAgent(t1, id, "a-p1")).toEqual({ removed: true });
    });
  });

  describe("access", () => {
    it("refuses everything for someone who does not teach the class as if it did not exist, and changes nothing", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      await expect(lib.listAssignedAgents(stranger, id)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(lib.listAssignableAgents(stranger, id)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(lib.assignAgent(t2, id, "a-p2")).rejects.toBeInstanceOf(ForbiddenError);
      await expect(lib.unassignAgent(t2, id, "a-p1")).rejects.toBeInstanceOf(ForbiddenError);
      expect(await assigned(t1, id)).toEqual(["a-p1"]);
    });

    it("refuses to change the agents of an archived class, and still lists them", async () => {
      const id = await make();
      await lib.assignAgent(t1, id, "a-p1");
      await admin_.setClassArchived(t1, id, true);
      await expect(lib.assignAgent(t1, id, "a-p1")).rejects.toThrow("班級已封存");
      await expect(lib.unassignAgent(t1, id, "a-p1")).rejects.toThrow("班級已封存");
      expect(await assigned(t1, id)).toEqual(["a-p1"]);
    });
  });

  // The class row is locked while the archived state is read. Another connection archives the class and has not
  // committed yet: a call that does not lock reads "not archived", and then writes into an archived class.
  it("waits for an archive in progress and then refuses, instead of adding to an archived class", async () => {
    const id = await make();
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("update classes set archived_at = now() where id = $1", [id]);
      const pending = lib.assignAgent(t1, id, "a-p1").then(() => "added", (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await pending).toBe("班級已封存，不能修改 Agent");
      expect(await assigned(t1, id)).toEqual([]);
    } finally {
      conn.release();
      await holder.end();
    }
  });
});
