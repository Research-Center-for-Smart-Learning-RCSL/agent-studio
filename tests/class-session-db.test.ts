// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("class session check", () => {
  let lib: typeof import("../src/lib/class-session");
  let classes: typeof import("../src/lib/classes");
  let admin: typeof import("../src/lib/class-admin");
  let route: typeof import("../src/app/api/runtime/v1/class-session/route");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t1@example.com", isAdmin: false };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.RUNTIME_TOKEN = "runtime-secret";
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/class-session");
    classes = await import("../src/lib/classes");
    admin = await import("../src/lib/class-admin");
    route = await import("../src/app/api/runtime/v1/class-session/route");
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email) values ('t1@example.com')");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true),('p2','o1','Proj Two',false)");
    await sql(`insert into agents (id, project_id, name, published_version, archived_at) values
      ('a-1','p1','Alpha',1,null),('a-2','p1','Bravo',1,null),('a-3','p1','Charlie',1,null),
      ('a-draft','p1','Draft',null,null),('a-old','p1','Old',1,now()),('a-inactive','p2','Idle',1,null)`);
  });

  afterAll(async () => {
    await end();
  });

  const make = async () => classes.createClass(teacher, "Section A");
  const student = async (classId: string, no: string, name = `Student ${no}`, removed = false) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash, removed_at) values ($1,$2,$3, md5($4::text), $5) returning id", [classId, no, name, `${classId}-${no}-${removed}`, removed ? new Date() : null])).rows[0].id);
  const classGets = (classId: string, agent: string) => sql("insert into class_agents (class_id, agent_id) values ($1,$2)", [classId, agent]);
  const studentGets = (rosterId: string, agent: string) => sql("insert into roster_agents (roster_id, agent_id) values ($1,$2)", [rosterId, agent]);
  const check = (classCode: string, studentNo?: string) => lib.checkClassSession({ classCode, studentNo });
  const agentIds = (answer: Awaited<ReturnType<typeof check>>) => (answer.status === "ok" ? answer.agents.map((a) => a.id) : answer.status);

  describe("the answer", () => {
    it("says unknown_class for a code that is not a code, does not exist, or belongs to an archived class", async () => {
      const { id, classCode } = await make();
      await classGets(id, "a-1");
      for (const code of ["", "ABC", "ABCDEF1", "IIIIII", "000000"]) expect((await check(code)).status, code).toBe("unknown_class");
      expect((await check(classCode === "AAAAAA" ? "BBBBBB" : "AAAAAA")).status).toBe("unknown_class");
      await admin.setClassArchived(teacher, id, true);
      expect((await check(classCode)).status).toBe("unknown_class");
      expect((await check(classCode, "1")).status).toBe("unknown_class");
    });

    it("accepts the code in lower case and with spaces around it", async () => {
      const { classCode } = await make();
      expect((await check(` ${classCode.toLowerCase()} `)).status).toBe("ok");
    });

    it("gives the class id and name and only the agents of the class when no number is sent, leaving out the ones that cannot be used", async () => {
      const { id, classCode } = await make();
      const one = await student(id, "1");
      for (const agent of ["a-1", "a-draft", "a-old", "a-inactive"]) await classGets(id, agent);
      await studentGets(one, "a-2");
      expect(await check(classCode)).toEqual({ status: "ok", class: { id, name: "Section A" }, agents: [{ id: "a-1", name: "Alpha", organization: "Org One", project: "Proj One" }] });
    });

    it("adds the student's id and the agents given to that student by name, and no other student's", async () => {
      const { id, classCode } = await make();
      const [mine, theirs] = [await student(id, "1"), await student(id, "2")];
      await classGets(id, "a-1");
      await studentGets(mine, "a-2");
      await studentGets(theirs, "a-3");
      const answer = await check(classCode, "1");
      expect(answer).toMatchObject({ status: "ok", class: { id }, student: { id: mine } });
      expect(agentIds(answer)).toEqual(["a-1", "a-2"]);
      expect(agentIds(await check(classCode, "2"))).toEqual(["a-1", "a-3"]);
    });

    it("says unknown_student for a number the class does not have, one that was removed, and one from another class", async () => {
      const { id, classCode } = await make();
      const other = await make();
      await student(id, "1");
      await student(id, "9", "Gone", true);
      await student(other.id, "5");
      for (const no of ["2", "9", "5", "", "   ", "x".repeat(33)]) expect((await check(classCode, no)).status, JSON.stringify(no)).toBe("unknown_student");
      expect((await check(classCode, " 1 ")).status).toBe("ok");
    });

    it("gives a number that is reused after a removal to the new student, not the removed one", async () => {
      const { id, classCode } = await make();
      const removed = await student(id, "7", "Gone", true);
      const current = await student(id, "7");
      const answer = await check(classCode, "7");
      expect(answer).toMatchObject({ status: "ok", student: { id: current } });
      expect(current).not.toBe(removed);
    });

    it("reads a number the way the roster import stores it, and keeps case", async () => {
      const { id, classCode } = await make();
      await student(id, "123");
      await student(id, "b7");
      expect((await check(classCode, "１２３")).status).toBe("ok");
      expect((await check(classCode, "b7")).status).toBe("ok");
      expect((await check(classCode, "B7")).status).toBe("unknown_student");
    });

    it("lets a student who has bound no account in, and never returns a name or an address", async () => {
      const { id, classCode } = await make();
      await student(id, "1", "Secret Name");
      await classGets(id, "a-1");
      const answer = await check(classCode, "1");
      expect(answer.status).toBe("ok");
      expect(JSON.stringify(answer)).not.toMatch(/Secret|@/);
    });

    it("still names the class by the same id after the code is reset, and refuses the old code", async () => {
      const { id, classCode } = await make();
      const { classCode: next } = await admin.resetClassCode(teacher, id);
      expect((await check(classCode)).status).toBe("unknown_class");
      expect(await check(next)).toMatchObject({ status: "ok", class: { id } });
    });
  });

  describe("POST /api/runtime/v1/class-session", () => {
    const call = (body: unknown, token: string | null = "runtime-secret") =>
      route.POST(
        new Request("http://studio.test/api/runtime/v1/class-session", {
          method: "POST",
          headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        {} as never,
      );

    it("refuses a missing or wrong token before it looks at the body", async () => {
      for (const token of [null, "wrong", "runtime-secre", "runtime-secret-"]) expect((await call({ classCode: "ABCDEF" }, token)).status, String(token)).toBe(401);
      expect((await call("not json", "wrong")).status).toBe(401);
    });

    it("answers a body that is not usable with a 400", async () => {
      for (const body of ["not json", "null", "[]", "{}", { classCode: 5 }, { classCode: "ABCDEF", studentNo: 7 }, { classCode: "x".repeat(65) }]) {
        expect((await call(body)).status, JSON.stringify(body)).toBe(400);
      }
    });

    it("answers a wrong code and a wrong number with a 200 and a status, and a good pair with the ids", async () => {
      const { id, classCode } = await make();
      const mine = await student(id, "1");
      await classGets(id, "a-1");
      const wrongClass = await call({ classCode: "ABCDEF" });
      expect([wrongClass.status, await wrongClass.json()]).toEqual([200, { status: "unknown_class" }]);
      const wrongStudent = await call({ classCode, studentNo: "2" });
      expect([wrongStudent.status, await wrongStudent.json()]).toEqual([200, { status: "unknown_student" }]);
      const good = await call({ classCode, studentNo: "1" });
      expect(good.status).toBe(200);
      expect(good.headers.get("cache-control")).toBe("no-store");
      expect(await good.json()).toMatchObject({ status: "ok", class: { id }, student: { id: mine } });
    });
  });
});
