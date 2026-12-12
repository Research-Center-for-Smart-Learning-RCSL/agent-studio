// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("roster", () => {
  let classes: typeof import("../src/lib/classes");
  let lib: typeof import("../src/lib/roster");
  let parse: typeof import("../src/lib/roster-import").parseRosterText;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;
  let pool: import("pg").Pool;

  const teacher = { email: "t@example.com", isAdmin: false };
  const other = { email: "o@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  let classId: string;

  const rows = (text: string) => parse(text).rows;
  const names = async () => (await lib.listRoster(teacher, classId)).map((s) => `${s.studentNo}:${s.name}`);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    classes = await import("../src/lib/classes");
    lib = await import("../src/lib/roster");
    parse = (await import("../src/lib/roster-import")).parseRosterText;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events restart identity cascade");
    await sql("insert into users (email) values ('t@example.com'), ('o@example.com'), ('a@example.com'), ('s@example.com')");
    classId = (await classes.createClass(teacher, "C")).id;
  });

  afterAll(async () => {
    await end();
  });

  it("adds students, each with its own invite hash and no readable invite code", async () => {
    const counts = await lib.applyRoster(teacher, classId, rows("2\tBob\n1\tAlice"));
    expect(counts).toMatchObject({ add: 2, rename: 0 });
    expect(await names()).toEqual(["1:Alice", "2:Bob"]);
    const hashes = (await sql("select invite_hash from roster where class_id = $1", [classId])).rows.map((r) => r.invite_hash as string);
    expect(new Set(hashes).size).toBe(2);
    for (const hash of hashes) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("lists numeric student numbers in numeric order", async () => {
    await lib.applyRoster(teacher, classId, rows("10\tJ\n9\tI\n100\tK\n2\tB"));
    expect((await lib.listRoster(teacher, classId)).map((s) => s.studentNo)).toEqual(["2", "9", "10", "100"]);
  });

  it("a second import renames and adds but keeps a student's binding", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice\n2\tBob"));
    await sql("update roster set bound_email = 's@example.com', bound_sub = 'sub-1', bound_at = now() where student_no = '1'");
    const counts = await lib.applyRoster(teacher, classId, rows("1\tAlicia\n2\tBob\n3\tCara"));
    expect(counts).toMatchObject({ add: 1, rename: 1, same: 1 });
    expect(await names()).toEqual(["1:Alicia", "2:Bob", "3:Cara"]);
    const bound = (await sql("select bound_email, bound_sub from roster where student_no = '1'")).rows[0];
    expect(bound).toEqual({ bound_email: "s@example.com", bound_sub: "sub-1" });
    expect((await lib.listRoster(teacher, classId)).map((s) => s.bound)).toEqual([true, false, false]);
  });

  it("imports nothing at all when any row has a problem", async () => {
    await expect(lib.applyRoster(teacher, classId, rows("1\tAlice\n2"))).rejects.toThrow("貼上的內容有錯誤");
    expect(await names()).toEqual([]);
  });

  it("says what is wrong when a single student is added by hand, and refuses a number already there", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    await expect(lib.applyRoster(teacher, classId, [{ line: 1, studentNo: "1", name: "Other" }], { existingIsError: true })).rejects.toThrow("這個班級已有這個學號");
    await expect(lib.applyRoster(teacher, classId, [{ line: 1, studentNo: "", name: "X" }], { existingIsError: true })).rejects.toThrow("學號是空的");
    expect(await names()).toEqual(["1:Alice"]);
  });

  it("waits for a concurrent change to the class and then sees its result, instead of adding the same number twice", async () => {
    // Another connection holds the class row and adds student 1 but has not committed yet.
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select id from classes where id = $1 for update", [classId]);
      await holder.query("insert into roster (class_id, student_no, name, invite_hash) values ($1, '1', 'First', 'h-first')", [classId]);
      let settled = false;
      const later = lib.applyRoster(teacher, classId, rows("1	Second")).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      // Without the lock this would already have run into the other connection's uncommitted row.
      expect(settled).toBe(false);
      await holder.query("commit");
      expect(await later).toMatchObject({ add: 0, rename: 1 });
      expect(await names()).toEqual(["1:Second"]);
    } finally {
      holder.release();
    }
  });

  it("removes a student without deleting the row, and frees the number for adding again", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    const [student] = await lib.listRoster(teacher, classId);
    await lib.removeStudent(teacher, classId, student.id);
    expect(await names()).toEqual([]);
    expect((await sql("select removed_at from roster where id = $1", [student.id])).rows[0].removed_at).not.toBeNull();
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    expect(await names()).toEqual(["1:Alice"]);
    await expect(lib.removeStudent(teacher, classId, student.id)).rejects.toThrow("找不到這位學生");
  });

  it("only removes a student through the class the student belongs to", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    const [student] = await lib.listRoster(teacher, classId);
    const otherClass = (await classes.createClass(teacher, "D")).id;
    await expect(lib.removeStudent(teacher, otherClass, student.id)).rejects.toThrow("找不到這位學生");
    expect(await names()).toEqual(["1:Alice"]);
  });

  it("refuses anyone who does not teach the class, for reading and for every change, and allows an administrator", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    const [student] = await lib.listRoster(teacher, classId);
    await expect(lib.listRoster(other, classId)).rejects.toThrow("forbidden");
    await expect(lib.previewRoster(other, classId, rows("2\tB"))).rejects.toThrow("forbidden");
    await expect(lib.applyRoster(other, classId, rows("2\tB"))).rejects.toThrow("forbidden");
    await expect(lib.removeStudent(other, classId, student.id)).rejects.toThrow("forbidden");
    expect(await names()).toEqual(["1:Alice"]);
    expect(await lib.listRoster(admin, classId)).toHaveLength(1);
    await lib.applyRoster(admin, classId, rows("2\tBob"));
  });

  it("refuses to change an archived class", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    const [student] = await lib.listRoster(teacher, classId);
    await sql("update classes set archived_at = now() where id = $1", [classId]);
    await expect(lib.applyRoster(teacher, classId, rows("2\tB"))).rejects.toThrow("已封存");
    await expect(lib.removeStudent(teacher, classId, student.id)).rejects.toThrow("已封存");
    expect(await names()).toEqual(["1:Alice"]);
  });

  it("refuses a preview of an archived class, so a teacher is not led to a confirm that cannot work", async () => {
    await sql("update classes set archived_at = now() where id = $1", [classId]);
    await expect(lib.previewRoster(teacher, classId, rows("2\tB"))).rejects.toThrow("已封存");
  });

  it("matches a full-width student number with the stored ordinary one", async () => {
    await lib.applyRoster(teacher, classId, rows("123\tAmy"));
    const { plan } = await lib.previewRoster(teacher, classId, rows("１２３\tAmy Lee"));
    expect(plan.map((p) => p.action)).toEqual(["rename"]);
    await lib.applyRoster(teacher, classId, rows("１２３\tAmy Lee"));
    expect(await names()).toEqual(["123:Amy Lee"]);
  });

  it("previews without changing anything", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    const { plan, counts } = await lib.previewRoster(teacher, classId, rows("1\tAlicia\n2\tBob"));
    expect(plan.map((p) => p.action)).toEqual(["rename", "add"]);
    expect(counts).toMatchObject({ add: 1, rename: 1 });
    expect(await names()).toEqual(["1:Alice"]);
  });

  it("writes counts to the audit log and never a name or a student number", async () => {
    await lib.applyRoster(teacher, classId, rows("410999\tZelda Quux"));
    const [student] = await lib.listRoster(teacher, classId);
    await lib.removeStudent(teacher, classId, student.id);
    const audit = (await sql("select action, detail from audit_events where action like 'roster.%' order by id")).rows;
    expect(audit.map((a) => a.action)).toEqual(["roster.import", "roster.remove"]);
    expect(audit[0].detail).toEqual({ added: 1, renamed: 0 });
    const text = JSON.stringify(audit);
    expect(text).not.toContain("Zelda");
    expect(text).not.toContain("410999");
  });

  it("leaves no audit record for an import that changed nothing", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    expect((await sql("select count(*)::int as n from audit_events where action = 'roster.import'")).rows[0].n).toBe(1);
  });
});
