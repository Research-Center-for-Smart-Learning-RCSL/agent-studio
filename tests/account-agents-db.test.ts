// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("agents of an account", () => {
  let lib: typeof import("../src/lib/account-agents");
  let classes: typeof import("../src/lib/classes");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t1@example.com", isAdmin: false };
  const ids = async (account: import("../src/lib/account-schema").Account) => {
    const result = await lib.agentsForAccount(account);
    return result.restricted ? result.agents.map((a) => a.id) : "free";
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/account-agents");
    classes = await import("../src/lib/classes");
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin, google_sub) values ('t1@example.com',false,null),('admin@example.com',true,'sub-admin'),('s1@example.com',false,'sub-s1'),('s2@example.com',false,null),('s3@example.com',false,null)");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true),('p2','o1','Proj Two',false)");
    await sql("insert into memberships (user_email, organization_id, role) values ('t1@example.com','o1','viewer')");
    await sql(`insert into agents (id, project_id, name, published_version, archived_at) values
      ('a-1','p1','Alpha',1,null),('a-2','p1','Bravo',1,null),('a-3','p1','Charlie',1,null),
      ('a-draft','p1','Draft',null,null),('a-old','p1','Old',1,now()),('a-inactive','p2','Idle',1,null)`);
  });

  afterAll(async () => {
    await end();
  });

  const make = async () => (await classes.createClass(teacher, "Section A")).id;
  const student = async (classId: string, no: string, boundEmail: string | null, boundSub: string | null = null) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash, bound_email, bound_sub) values ($1,$2,$3, md5($4::text), $5, $6) returning id", [classId, no, `Student ${no}`, `${classId}:${no}`, boundEmail, boundSub])).rows[0].id);
  const classGets = (classId: string, agent: string) => sql("insert into class_agents (class_id, agent_id) values ($1,$2)", [classId, agent]);
  const studentGets = (rosterId: string, agent: string) => sql("insert into roster_agents (roster_id, agent_id) values ($1,$2)", [rosterId, agent]);

  it("does not restrict an account that is no student, or that nobody knows", async () => {
    const c = await make();
    await student(c, "1", "s1@example.com");
    await classGets(c, "a-1");
    expect(await ids({ email: "stranger@example.com" })).toBe("free");
    expect(await ids({ sub: "sub-nobody" })).toBe("free");
    expect(await ids({ email: "s2@example.com" })).toBe("free");
  });

  it("gives a student the agents of the class and the ones given to them, and no other student's", async () => {
    const c = await make();
    const [mine, theirs] = [await student(c, "1", "s1@example.com"), await student(c, "2", "s2@example.com")];
    await classGets(c, "a-1");
    await studentGets(mine, "a-2");
    await studentGets(theirs, "a-3");
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1", "a-2"]);
    expect(await ids({ email: "s2@example.com" })).toEqual(["a-1", "a-3"]);
  });

  it("names each agent with the organization and project the chat request carries", async () => {
    const c = await make();
    await student(c, "1", "s1@example.com");
    await classGets(c, "a-1");
    expect(await lib.agentsForAccount({ email: "s1@example.com" })).toEqual({ restricted: true, agents: [{ id: "a-1", name: "Alpha", organization: "Org One", project: "Proj One", group: "Section A" }] });
  });

  describe("the group an agent is shown under", () => {
    const groups = async (account: import("../src/lib/account-schema").Account) => {
      const result = await lib.agentsForAccount(account);
      return result.restricted ? Object.fromEntries(result.agents.map((a) => [a.id, a.group])) : "free";
    };

    it("is the class that gave the agent, the first by name when two did, and empty for one given by name only", async () => {
      const b = (await classes.createClass(teacher, "Section B")).id;
      const a = await make();
      const [inA, inB] = [await student(a, "1", "s1@example.com"), await student(b, "7", "s1@example.com")];
      await classGets(b, "a-1");
      await classGets(a, "a-1");
      await classGets(b, "a-2");
      await studentGets(inA, "a-3");
      await studentGets(inB, "a-3");
      expect(await groups({ email: "s1@example.com" })).toEqual({ "a-1": "Section A", "a-2": "Section B", "a-3": "" });
    });

    it("names a class given to the student by name only when the class also holds the agent", async () => {
      const a = await make();
      const mine = await student(a, "1", "s1@example.com");
      await classGets(a, "a-1");
      await studentGets(mine, "a-1");
      expect(await groups({ email: "s1@example.com" })).toEqual({ "a-1": "Section A" });
    });
  });

  it("counts an agent held twice once", async () => {
    const c = await make();
    const s = await student(c, "1", "s1@example.com");
    await classGets(c, "a-1");
    await studentGets(s, "a-1");
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
  });

  it("finds the student by email or by Google ID, either one", async () => {
    const c = await make();
    await student(c, "1", "s1@example.com", "sub-s1");
    await student(c, "2", "s2@example.com", null);
    await classGets(c, "a-1");
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
    expect(await ids({ sub: "sub-s1" })).toEqual(["a-1"]);
    // The ID the chat backend knows is not the one stored, but the email is: still the same student.
    expect(await ids({ email: "s1@example.com", sub: "another-id" })).toEqual(["a-1"]);
    expect(await ids({ email: "s2@example.com", sub: "whatever" })).toEqual(["a-1"]);
    expect(await ids({ sub: "another-id" })).toBe("free");
  });

  it("takes the union over every class the student is in", async () => {
    const [c1, c2] = [await make(), await make()];
    await student(c1, "1", "s1@example.com");
    await student(c2, "1", "s1@example.com");
    await classGets(c1, "a-1");
    await classGets(c2, "a-2");
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1", "a-2"]);
  });

  it("ignores an archived class and a student removed from it", async () => {
    const [kept, archived, removedFrom] = [await make(), await make(), await make()];
    await student(kept, "1", "s1@example.com");
    await student(archived, "1", "s1@example.com");
    const gone = await student(removedFrom, "1", "s1@example.com");
    await classGets(kept, "a-1");
    await classGets(archived, "a-2");
    await classGets(removedFrom, "a-3");
    await sql("update classes set archived_at = now() where id = $1", [archived]);
    await sql("update roster set removed_at = now() where id = $1", [gone]);
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
    await sql("update classes set archived_at = now() where id = $1", [kept]);
    expect(await ids({ email: "s1@example.com" })).toBe("free");
  });

  it("leaves out an agent that cannot be used, and a student left with none is restricted to nothing", async () => {
    const c = await make();
    await student(c, "1", "s1@example.com");
    for (const a of ["a-1", "a-draft", "a-old", "a-inactive"]) await classGets(c, a);
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
    await sql("delete from class_agents where agent_id = 'a-1'");
    expect(await ids({ email: "s1@example.com" })).toEqual([]);
  });

  it("restricts a student of a class that has no agents to none", async () => {
    const c = await make();
    await student(c, "1", "s1@example.com");
    expect(await ids({ email: "s1@example.com" })).toEqual([]);
  });

  it("never restricts an administrator or a member, even when bound to a class", async () => {
    const c = await make();
    await student(c, "1", "t1@example.com");
    await student(c, "2", "admin@example.com", "sub-admin");
    await classGets(c, "a-1");
    expect(await ids({ email: "t1@example.com" })).toBe("free");
    expect(await ids({ email: "admin@example.com" })).toBe("free");
    expect(await ids({ sub: "sub-admin" })).toBe("free");
  });

  it("is restricted again once a member loses every membership", async () => {
    const c = await make();
    await student(c, "1", "t1@example.com");
    await classGets(c, "a-1");
    await sql("delete from memberships where user_email = 't1@example.com'");
    expect(await ids({ email: "t1@example.com" })).toEqual(["a-1"]);
  });

  it("matches an ID that has dots and colons, as Studio stores any non-blank ID", async () => {
    const c = await make();
    await student(c, "1", null, "a.b:c@d");
    await classGets(c, "a-1");
    expect(await ids({ sub: "a.b:c@d" })).toEqual(["a-1"]);
  });

  it("exempts an account when either identifier belongs to staff, as the design says", async () => {
    const c = await make();
    await student(c, "1", "s1@example.com");
    await classGets(c, "a-1");
    expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
    expect(await ids({ email: "s1@example.com", sub: "sub-admin" })).toBe("free");
  });

  describe("a person with Studio access who chooses to appear as a student", () => {
    const chooseClass = (...emails: string[]) => sql("update users set app_access = 'class' where email = any($1)", [emails]);

    // The member has signed in with Google, so the chat backend's ID finds the same account as the email does.
    beforeEach(() => sql("update users set google_sub = 'sub-t1' where email = 't1@example.com'"));

    it("is not restricted by default, which is what every account had before the choice existed", async () => {
      const c = await make();
      await student(c, "1", "t1@example.com");
      await classGets(c, "a-1");
      expect((await sql("select app_access from users where email = 't1@example.com'")).rows[0].app_access).toBe("full");
      expect(await ids({ email: "t1@example.com" })).toBe("free");
      expect(await ids({ sub: "sub-t1" })).toBe("free");
    });

    it("is limited to the class's agents and the ones given by name, whether a member or an administrator", async () => {
      const c = await make();
      const mine = await student(c, "1", "t1@example.com", "sub-t1");
      await student(c, "2", "admin@example.com", "sub-admin");
      await classGets(c, "a-1");
      await studentGets(mine, "a-2");
      await chooseClass("t1@example.com", "admin@example.com");
      expect(await ids({ email: "t1@example.com" })).toEqual(["a-1", "a-2"]);
      expect(await ids({ sub: "sub-t1" })).toEqual(["a-1", "a-2"]);
      expect(await ids({ email: "admin@example.com" })).toEqual(["a-1"]);
      expect(await ids({ sub: "sub-admin" })).toEqual(["a-1"]);
    });

    it("is free again as soon as the choice goes back to full", async () => {
      const c = await make();
      await student(c, "1", "t1@example.com");
      await classGets(c, "a-1");
      await chooseClass("t1@example.com");
      expect(await ids({ email: "t1@example.com" })).toEqual(["a-1"]);
      await sql("update users set app_access = 'full' where email = 't1@example.com'");
      expect(await ids({ email: "t1@example.com" })).toBe("free");
    });

    it("is not restricted while not bound, since there is no class to be limited to", async () => {
      await chooseClass("t1@example.com", "admin@example.com");
      expect(await ids({ email: "t1@example.com" })).toBe("free");
      expect(await ids({ email: "admin@example.com" })).toBe("free");
    });

    it("is not restricted once removed from the class or once the class is archived", async () => {
      const c = await make();
      const row = await student(c, "1", "t1@example.com");
      await classGets(c, "a-1");
      await chooseClass("t1@example.com");
      expect(await ids({ email: "t1@example.com" })).toEqual(["a-1"]);
      await sql("update roster set removed_at = now() where id = $1", [row]);
      expect(await ids({ email: "t1@example.com" })).toBe("free");
      await sql("update roster set removed_at = null where id = $1", [row]);
      await sql("update classes set archived_at = now() where id = $1", [c]);
      expect(await ids({ email: "t1@example.com" })).toBe("free");
    });

    it("stays restricted when a member in class mode loses every membership", async () => {
      const c = await make();
      await student(c, "1", "t1@example.com");
      await classGets(c, "a-1");
      await chooseClass("t1@example.com");
      await sql("delete from memberships where user_email = 't1@example.com'");
      expect(await ids({ email: "t1@example.com" })).toEqual(["a-1"]);
    });

    it("changes nothing for a student without Studio access, whatever value is stored on the account", async () => {
      const c = await make();
      await student(c, "1", "s1@example.com", "sub-s1");
      await classGets(c, "a-1");
      expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
      await sql("update users set app_access = 'full' where email = 's1@example.com'");
      expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
      await chooseClass("s1@example.com");
      expect(await ids({ email: "s1@example.com" })).toEqual(["a-1"]);
    });

    it("lets one matched staff row in full mode free the account, as with any other staff match", async () => {
      const c = await make();
      await student(c, "1", "t1@example.com", "sub-t1");
      await classGets(c, "a-1");
      await chooseClass("t1@example.com");
      // The email belongs to a member who chose the class, the ID to an administrator who did not: one matched row is
      // staff in full mode, so the account is free, the same rule as before the choice existed.
      expect(await ids({ email: "t1@example.com", sub: "sub-admin" })).toBe("free");
      // Both identifiers on the member who chose the class, or the other on someone who is no staff, stay limited.
      expect(await ids({ email: "t1@example.com", sub: "sub-t1" })).toEqual(["a-1"]);
      expect(await ids({ email: "t1@example.com", sub: "sub-s1" })).toEqual(["a-1"]);
    });
  });

  it("refuses to look up nobody, which would match every row", async () => {
    await expect(lib.agentsForAccount({})).rejects.toThrow(/needs an email or a Google ID/);
  });
});
