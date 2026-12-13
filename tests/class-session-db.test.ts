// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/class-code", async (original) => {
  const real = await original<typeof import("../src/lib/class-code")>();
  return { ...real, newClassCode: vi.fn(real.newClassCode) };
});

const url = process.env.TEST_DATABASE_URL;
const CREDENTIAL = "device-secret";

describe.skipIf(!url)("class session check", () => {
  let session: typeof import("../src/lib/class-session");
  let classes: typeof import("../src/lib/classes");
  let admin: typeof import("../src/lib/class-admin");
  let route: typeof import("../src/app/api/rcsl/class-session/route");
  let newClassCode: ReturnType<typeof vi.fn>;
  let realNewClassCode: () => string;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t1@example.com", isAdmin: false };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.RCSL_AUTHORIZATION = CREDENTIAL;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    session = await import("../src/lib/class-session");
    classes = await import("../src/lib/classes");
    admin = await import("../src/lib/class-admin");
    route = await import("../src/app/api/rcsl/class-session/route");
    newClassCode = (await import("../src/lib/class-code")).newClassCode as never;
    realNewClassCode = (await vi.importActual<typeof import("../src/lib/class-code")>("../src/lib/class-code")).newClassCode;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email) values ('t1@example.com')");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true),('p2','o1','Proj Two',false)");
    await sql(`insert into agents (id, project_id, name, published_version, archived_at) values
      ('a-1','p1','Alpha',1,null),('a-2','p1','Bravo',1,null),('a-3','p1','Charlie',1,null),
      ('a-draft','p1','Draft',null,null),('a-old','p1','Old',1,now()),('a-inactive','p2','Idle',1,null)`);
    vi.mocked(newClassCode).mockReset().mockImplementation(realNewClassCode);
  });

  afterAll(async () => {
    await end();
  });

  const make = async () => classes.createClass(teacher, "Section A");
  const student = async (classId: string, no: string, name = `Student ${no}`, removed = false) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash, removed_at) values ($1,$2,$3, md5($4::text), $5) returning id", [classId, no, name, `${classId}-${no}`, removed ? new Date() : null])).rows[0].id);
  const classGets = (classId: string, agent: string) => sql("insert into class_agents (class_id, agent_id) values ($1,$2)", [classId, agent]);
  const studentGets = (rosterId: string, agent: string) => sql("insert into roster_agents (roster_id, agent_id) values ($1,$2)", [rosterId, agent]);
  const agentIds = (answer: Awaited<ReturnType<typeof session.checkClassSession>>) => (answer.status === "ok" ? answer.agents.map((a) => a.id) : answer.status);
  const refusals = async () => Number((await sql("select count(*) from audit_events where action = 'class_session.refused'")).rows[0].count);

  describe("the answer", () => {
    it("says unknown_class for a code that is not a code, does not exist, or belongs to an archived class", async () => {
      const { id, classCode } = await make();
      await classGets(id, "a-1");
      for (const code of ["", "ABC", "ABCDEF1", "IIIIII", "000000"]) expect((await session.checkClassSession(code, undefined)).status, code).toBe("unknown_class");
      const missing = classCode === "AAAAAA" ? "BBBBBB" : "AAAAAA";
      expect((await session.checkClassSession(missing, undefined)).status).toBe("unknown_class");
      await admin.setClassArchived(teacher, id, true);
      expect((await session.checkClassSession(classCode, undefined)).status).toBe("unknown_class");
      expect((await session.checkClassSession(classCode, "1")).status).toBe("unknown_class");
    });

    it("accepts the code in lower case and with spaces around it", async () => {
      const { classCode } = await make();
      expect((await session.checkClassSession(` ${classCode.toLowerCase()} `, undefined)).status).toBe("ok");
    });

    it("gives only the agents of the class when no student number is sent, and leaves out the ones that cannot be used", async () => {
      const { id, classCode } = await make();
      const one = await student(id, "1");
      for (const agent of ["a-1", "a-draft", "a-old", "a-inactive"]) await classGets(id, agent);
      await studentGets(one, "a-2");
      const answer = await session.checkClassSession(classCode, undefined);
      expect(answer).toEqual({ status: "ok", class: { name: "Section A" }, agents: [{ id: "a-1", name: "Alpha", organization: "Org One", project: "Proj One" }] });
    });

    it("adds the agents given to that student by name, and no other student's", async () => {
      const { id, classCode } = await make();
      const [mine, theirs] = [await student(id, "1"), await student(id, "2")];
      await classGets(id, "a-1");
      await studentGets(mine, "a-2");
      await studentGets(theirs, "a-3");
      expect(agentIds(await session.checkClassSession(classCode, "1"))).toEqual(["a-1", "a-2"]);
      expect(agentIds(await session.checkClassSession(classCode, "2"))).toEqual(["a-1", "a-3"]);
    });

    it("says unknown_student for a number the class does not have, one that was removed, and one from another class", async () => {
      const { id, classCode } = await make();
      const other = await make();
      await student(id, "1");
      await student(id, "9", "Gone", true);
      await student(other.id, "5");
      for (const no of ["2", "9", "5", "", "   ", "x".repeat(33), "1 "]) {
        const answer = await session.checkClassSession(classCode, no);
        expect(answer.status, JSON.stringify(no)).toBe(no === "1 " ? "ok" : "unknown_student");
      }
    });

    it("reads a number the way the roster import stores it, and keeps case", async () => {
      const { id, classCode } = await make();
      await student(id, "123");
      await student(id, "b7");
      expect((await session.checkClassSession(classCode, "１２３")).status).toBe("ok");
      expect((await session.checkClassSession(classCode, "b7")).status).toBe("ok");
      expect((await session.checkClassSession(classCode, "B7")).status).toBe("unknown_student");
    });

    it("lets a student who has bound no account in, and never returns a name or an address", async () => {
      const { id, classCode } = await make();
      await sql("update users set email = email where false");
      await student(id, "1", "Secret Name");
      await sql("update roster set bound_email = null, bound_sub = null where class_id = $1", [id]);
      await classGets(id, "a-1");
      const answer = await session.checkClassSession(classCode, "1");
      expect(answer.status).toBe("ok");
      expect(JSON.stringify(answer)).not.toContain("Secret");
    });
  });

  describe("class codes that were replaced", () => {
    it("keeps the old code, refuses it at the door, and never hands it out again", async () => {
      const { id, classCode } = await make();
      const { classCode: next } = await admin.resetClassCode(teacher, id);
      expect(next).not.toBe(classCode);
      expect((await sql("select code, class_id from retired_class_codes")).rows).toEqual([{ code: classCode, class_id: id }]);
      expect((await session.checkClassSession(classCode, undefined)).status).toBe("unknown_class");
      expect((await session.checkClassSession(next, undefined)).status).toBe("ok");

      const drawn = ["", classCode, classCode, "ZZZZZZ"];
      newClassCode.mockReset().mockImplementation(() => drawn.splice(1, 1)[0] ?? "ZZZZZZ");
      expect((await classes.createClass(teacher, "Section B")).classCode).toBe("ZZZZZZ");
    });

    it("is not asked to retire anything when the reset cannot happen", async () => {
      const { id } = await make();
      await admin.setClassArchived(teacher, id, true);
      await expect(admin.resetClassCode(teacher, id)).rejects.toThrow();
      expect((await sql("select count(*) from retired_class_codes")).rows[0].count).toBe("0");
    });

    it("goes with the class when the class is deleted", async () => {
      const { id } = await make();
      await admin.resetClassCode(teacher, id);
      await sql("delete from classes where id = $1", [id]);
      expect((await sql("select count(*) from retired_class_codes")).rows[0].count).toBe("0");
    });
  });

  describe("refusals and their limits", () => {
    const old = (n: number, detail: object, minutesAgo: number) =>
      sql("insert into audit_events (action, target_type, target_id, detail, created_at) select 'class_session.refused','class_session','unknown_class',$1::jsonb, now() - ($2 || ' minutes')::interval from generate_series(1,$3)", [JSON.stringify(detail), String(minutesAgo), n]);

    it("counts a refusal and not an answer", async () => {
      const { classCode } = await make();
      await session.recordRefusal("10.0.0.1", "abcdef", "unknown_class");
      expect(await refusals()).toBe(1);
      expect((await sql("select detail from audit_events where action = 'class_session.refused'")).rows[0].detail).toEqual({ address: "10.0.0.1", code: "ABCDEF" });
      expect((await session.checkClassSession(classCode, undefined)).status).toBe("ok");
      expect(await refusals()).toBe(1);
    });

    it("stops one address, one class code, and everyone together, each at its own number and inside its own window", async () => {
      const { perAddress, perCode, total } = session.refusalLimits;
      await old(perAddress.count - 1, { address: "10.0.0.1", code: "AAAAAA" }, 1);
      expect(await session.refusalsExhausted("10.0.0.1", "BBBBBB")).toBe(false);
      await old(1, { address: "10.0.0.1", code: "AAAAAA" }, 1);
      expect(await session.refusalsExhausted("10.0.0.1", "BBBBBB")).toBe(true);
      expect(await session.refusalsExhausted("10.0.0.2", "BBBBBB")).toBe(false);

      await sql("truncate audit_events");
      await old(perAddress.count, { address: "10.0.0.1", code: "AAAAAA" }, perAddress.minutes + 1);
      expect(await session.refusalsExhausted("10.0.0.1", "BBBBBB")).toBe(false);

      await sql("truncate audit_events");
      await old(perCode.count, { address: "unknown", code: "CCCCCC" }, perCode.minutes - 1);
      expect(await session.refusalsExhausted("10.0.0.9", "cccccc")).toBe(true);
      expect(await session.refusalsExhausted("10.0.0.9", "DDDDDD")).toBe(false);

      await sql("truncate audit_events");
      await old(total.count - 1, { address: "x", code: "Y" }, perAddress.minutes + 5);
      expect(await session.refusalsExhausted("10.0.0.9", "DDDDDD")).toBe(false);
      await old(1, { address: "x", code: "Y" }, perAddress.minutes + 5);
      expect(await session.refusalsExhausted("10.0.0.9", "DDDDDD")).toBe(true);
    });

    it("counts callers whose address is not known together", async () => {
      await old(session.refusalLimits.perAddress.count, { address: "unknown", code: "AAAAAA" }, 1);
      expect(await session.refusalsExhausted(null, "BBBBBB")).toBe(true);
    });
  });

  describe("POST /api/rcsl/class-session", () => {
    const call = (body: unknown, init: { credential?: string | null; address?: string } = {}) =>
      route.POST(
        new Request("http://studio.test/api/rcsl/class-session", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(init.credential === null ? {} : { authorization: init.credential ?? CREDENTIAL }),
            ...(init.address ? { "x-real-ip": init.address } : {}),
          },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
        {} as never,
      );

    it("refuses a wrong or missing credential before it reads the body, and leaves no trace", async () => {
      for (const credential of [null, "wrong", `${CREDENTIAL}x`]) expect((await call({ classCode: "ABCDEF" }, { credential })).status, String(credential)).toBe(401);
      expect((await call("not json", { credential: "wrong" })).status).toBe(401);
      expect(await refusals()).toBe(0);
    });

    it("answers a body that is not usable with a 400, and records nothing", async () => {
      for (const body of ["not json", "null", "[]", "{}", { classCode: 5 }, { classCode: "ABCDEF", studentNo: 7 }]) {
        expect((await call(body)).status, JSON.stringify(body)).toBe(400);
      }
      expect((await call("x".repeat(3000))).status).toBe(413);
      expect(await refusals()).toBe(0);
    });

    it("answers a wrong code and a wrong number with a 200 and a status, and counts each as a refusal from that address", async () => {
      const { id, classCode } = await make();
      await student(id, "1");
      await classGets(id, "a-1");
      const wrongClass = await call({ classCode: "ABCDEF" }, { address: "10.0.0.7" });
      expect([wrongClass.status, await wrongClass.json()]).toEqual([200, { status: "unknown_class" }]);
      const wrongStudent = await call({ classCode, studentNo: "2" }, { address: "10.0.0.7" });
      expect([wrongStudent.status, await wrongStudent.json()]).toEqual([200, { status: "unknown_student" }]);
      const good = await call({ classCode, studentNo: "1" }, { address: "10.0.0.7" });
      expect([good.status, (await good.json()).status]).toEqual([200, "ok"]);
      expect(good.headers.get("cache-control")).toBe("no-store");
      expect((await sql("select detail->>'address' as a from audit_events where action = 'class_session.refused' order by id")).rows).toEqual([{ a: "10.0.0.7" }, { a: "10.0.0.7" }]);
    });

    it("answers 429 with Retry-After once refused too often, writes nothing more, and still serves another address", async () => {
      const { id, classCode } = await make();
      await student(id, "1");
      await sql("insert into audit_events (action, target_type, target_id, detail) select 'class_session.refused','class_session','unknown_class',$1::jsonb from generate_series(1,$2)", [JSON.stringify({ address: "10.0.0.7", code: "ZZZZZZ" }), session.refusalLimits.perAddress.count]);
      const limited = await call({ classCode, studentNo: "1" }, { address: "10.0.0.7" });
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBe("60");
      expect(await refusals()).toBe(session.refusalLimits.perAddress.count);
      expect((await call({ classCode, studentNo: "1" }, { address: "10.0.0.8" })).status).toBe(200);
    });
  });
});
