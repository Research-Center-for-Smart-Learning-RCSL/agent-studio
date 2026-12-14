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
    process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");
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

  it("adds students, each with its own invite hash and no readable invite code in the database", async () => {
    const counts = await lib.applyRoster(teacher, classId, rows("2\tBob\n1\tAlice"));
    expect(counts).toMatchObject({ add: 2, rename: 0 });
    expect(await names()).toEqual(["1:Alice", "2:Bob"]);
    const hashes = (await sql("select invite_hash from roster where class_id = $1", [classId])).rows.map((r) => r.invite_hash as string);
    expect(new Set(hashes).size).toBe(2);
    for (const hash of hashes) expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives each new student a link the teacher can see again, which opens that student only and is not stored", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice\n2\tBob"));
    const first = await lib.listRoster(teacher, classId);
    expect(first.map((s) => s.inviteCode)).toEqual([expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), expect.stringMatching(/^[A-Za-z0-9_-]{22}$/)]);
    expect(first[0].inviteCode).not.toBe(first[1].inviteCode);
    // The same link on every reading, and not in any column.
    expect((await lib.listRoster(teacher, classId)).map((s) => s.inviteCode)).toEqual(first.map((s) => s.inviteCode));
    expect(JSON.stringify((await sql("select * from roster")).rows)).not.toContain(first[0].inviteCode!);
    const { hashInviteCode } = await import("../src/lib/invite-code");
    expect((await sql("select invite_hash from roster where student_no = '1'")).rows[0].invite_hash).toBe(hashInviteCode(first[0].inviteCode!));
  });

  it("shows no link for a row whose link was made before codes could be worked out, or under another server key", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice\n2\tBob"));
    await sql("update roster set invite_generation = 0 where student_no = '1'");
    const old = (await lib.listRoster(teacher, classId)).find((s) => s.studentNo === "2")!.inviteCode;
    expect(old).not.toBeNull();
    process.env.SECRETS_KEY = Buffer.alloc(32, 9).toString("base64");
    try {
      expect((await lib.listRoster(teacher, classId)).map((s) => s.inviteCode)).toEqual([null, null]);
    } finally {
      process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");
    }
  });

  it("shows no link for a student who is bound", async () => {
    await lib.applyRoster(teacher, classId, rows("1\tAlice"));
    await sql("update roster set bound_email = 's@example.com' where student_no = '1'");
    expect((await lib.listRoster(teacher, classId))[0]).toMatchObject({ bound: true, inviteCode: null });
  });

  describe("an email given in advance", () => {
    const student = async (no: string) => (await lib.listRoster(teacher, classId)).find((s) => s.studentNo === no)!;
    const bound = async (no: string) => (await sql("select bound_email, bound_sub, pending_email from roster where student_no = $1", [no])).rows[0];

    it("is kept as waiting when the account does not exist yet, lower-cased, and shown to the teacher", async () => {
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice", email: "  New.Student@Example.COM " });
      expect(await student("1")).toMatchObject({ bound: false, pendingEmail: "new.student@example.com" });
      expect(await bound("1")).toMatchObject({ bound_email: null });
    });

    it("binds at once, with the Google id, when the account already exists", async () => {
      await sql("update users set google_sub = 'sub-s' where email = 's@example.com'");
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice", email: "s@example.com" });
      expect(await bound("1")).toEqual({ bound_email: "s@example.com", bound_sub: "sub-s", pending_email: null });
      expect(await student("1")).toMatchObject({ bound: true, pendingEmail: null, inviteCode: null });
    });

    it("binds at the first sign-in of that account, writing an audit event with the row and no account", async () => {
      const join = await import("../src/lib/class-join");
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice", email: "later@example.com" });
      await sql("insert into users (email, google_sub) values ('later@example.com', 'sub-later')");
      expect(await join.claimPendingBindings("later@example.com")).toBe(1);
      expect(await bound("1")).toEqual({ bound_email: "later@example.com", bound_sub: "sub-later", pending_email: null });
      const events = (await sql("select actor, detail from audit_events where action = 'roster.bind'")).rows;
      expect(events).toEqual([{ actor: null, detail: { rosterId: expect.any(String), via: "email" } }]);
      expect(JSON.stringify(events)).not.toContain("later@example.com");
      expect(await join.claimPendingBindings("later@example.com")).toBe(0);
    });

    it("waits for the first sign-in when the account exists but has never signed in, so no row is bound without a Google id", async () => {
      const join = await import("../src/lib/class-join");
      await sql("update users set google_sub = null where email = 's@example.com'");
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice", email: "s@example.com" });
      expect(await bound("1")).toEqual({ bound_email: null, bound_sub: null, pending_email: "s@example.com" });
      await sql("update users set google_sub = 'sub-first' where email = 's@example.com'");
      expect(await join.claimPendingBindings("s@example.com")).toBe(1);
      expect(await bound("1")).toEqual({ bound_email: "s@example.com", bound_sub: "sub-first", pending_email: null });
    });

    it("stops another student waiting for an account once a link binds that account", async () => {
      const join = await import("../src/lib/class-join");
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Y", email: "later@example.com" });
      await lib.addStudent(teacher, classId, { studentNo: "2", name: "Z" });
      await sql("insert into users (email, google_sub) values ('later@example.com', null)");
      const z = (await lib.listRoster(teacher, classId)).find((s) => s.studentNo === "2")!;
      await join.bindInvite("later@example.com", z.inviteCode!);
      expect((await bound("1")).pending_email).toBeNull();
      expect((await bound("2")).bound_email).toBe("later@example.com");
    });

    it("does not bind a student of an archived class, or an account that already holds another student of the class", async () => {
      const join = await import("../src/lib/class-join");
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice", email: "s@example.com" });
      await sql("update roster set bound_email = null, pending_email = 's@example.com'");
      await lib.addStudent(teacher, classId, { studentNo: "2", name: "Bob" });
      await sql("update roster set bound_email = 's@example.com' where student_no = '2'");
      expect(await join.claimPendingBindings("s@example.com")).toBe(0);
      expect((await bound("1")).bound_email).toBeNull();
      await sql("update roster set bound_email = null where student_no = '2'");
      await sql("update classes set archived_at = now() where id = $1", [classId]);
      expect(await join.claimPendingBindings("s@example.com")).toBe(0);
    });

    it("refuses a bad address, one already used in the class and an archived class, adding nobody", async () => {
      await expect(lib.addStudent(teacher, classId, { studentNo: "1", name: "A", email: "not an email" })).rejects.toThrow("電子郵件的格式不正確");
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "A", email: "x@example.com" });
      await expect(lib.addStudent(teacher, classId, { studentNo: "2", name: "B", email: "X@example.com" })).rejects.toThrow("班上已有學生使用這個電子郵件");
      expect(await names()).toEqual(["1:A"]);
    });

    it("lets the same address wait in two different classes", async () => {
      const second = (await classes.createClass(teacher, "D")).id;
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "A", email: "x@example.com" });
      await lib.addStudent(teacher, second, { studentNo: "1", name: "A", email: "x@example.com" });
    });
  });

  describe("editing a student", () => {
    const only = async () => (await lib.listRoster(teacher, classId))[0];

    it("changes the number, the name and the waiting email together, and keeps the link", async () => {
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice" });
      const before = await only();
      await lib.updateStudent(teacher, classId, before.id, { studentNo: "７", name: " Alicia ", email: "Fresh@Example.com" });
      expect(await only()).toMatchObject({ id: before.id, studentNo: "7", name: "Alicia", pendingEmail: "fresh@example.com", inviteCode: before.inviteCode });
    });

    it("clears the waiting email when it is emptied", async () => {
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Alice", email: "waiting@example.com" });
      const row = await only();
      await lib.updateStudent(teacher, classId, row.id, { studentNo: "1", name: "Alice", email: "" });
      expect((await only()).pendingEmail).toBeNull();
    });

    it("refuses a number another student has, an invalid field and a student of another class, changing nothing", async () => {
      await lib.applyRoster(teacher, classId, rows("1\tAlice\n2\tBob"));
      const [a, b] = await lib.listRoster(teacher, classId);
      await expect(lib.updateStudent(teacher, classId, a.id, { studentNo: "2", name: "Alice", email: "" })).rejects.toThrow("這個班級已有這個學號");
      await expect(lib.updateStudent(teacher, classId, a.id, { studentNo: "1", name: "", email: "" })).rejects.toThrow("姓名是空的");
      await expect(lib.updateStudent(teacher, classId, a.id, { studentNo: "1", name: "Alice", email: "nope" })).rejects.toThrow("電子郵件的格式不正確");
      await lib.updateStudent(teacher, classId, b.id, { studentNo: "2", name: "Bob", email: "x@example.com" });
      await expect(lib.updateStudent(teacher, classId, a.id, { studentNo: "1", name: "Alice", email: "x@example.com" })).rejects.toThrow("班上已有學生使用這個電子郵件");
      const other = (await classes.createClass(teacher, "E")).id;
      await expect(lib.updateStudent(teacher, other, a.id, { studentNo: "1", name: "Alice", email: "" })).rejects.toThrow("找不到這位學生");
      expect(await names()).toEqual(["1:Alice", "2:Bob"]);
    });

    it("keeps a number free for another student once it has been changed away from", async () => {
      await lib.applyRoster(teacher, classId, rows("1\tAlice"));
      const a = await only();
      await lib.updateStudent(teacher, classId, a.id, { studentNo: "5", name: "Alice", email: "" });
      await lib.addStudent(teacher, classId, { studentNo: "1", name: "Bob" });
      expect(await names()).toEqual(["1:Bob", "5:Alice"]);
    });

    it("does not give or change the email of a student who is bound, but still changes the name", async () => {
      await lib.applyRoster(teacher, classId, rows("1\tAlice"));
      const a = await only();
      await sql("update roster set bound_email = 's@example.com' where id = $1", [a.id]);
      await expect(lib.updateStudent(teacher, classId, a.id, { studentNo: "1", name: "Alice", email: "other@example.com" })).rejects.toThrow("這位學生已經綁定帳號");
      await lib.updateStudent(teacher, classId, a.id, { studentNo: "1", name: "Alicia", email: "" });
      expect(await sql("select name, bound_email from roster where id = $1", [a.id])).toMatchObject({ rows: [{ name: "Alicia", bound_email: "s@example.com" }] });
    });

    it("refuses an archived class, a stranger, and writes an audit event without values or nothing when nothing changed", async () => {
      await lib.applyRoster(teacher, classId, rows("1\t王小明"));
      const a = await only();
      await lib.updateStudent(teacher, classId, a.id, { studentNo: "1", name: "王小明", email: "" });
      expect((await sql("select 1 from audit_events where action = 'roster.update'")).rows).toHaveLength(0);
      await lib.updateStudent(teacher, classId, a.id, { studentNo: "2", name: "王大明", email: "v@example.com" });
      const events = (await sql("select detail from audit_events where action = 'roster.update'")).rows;
      expect(events).toEqual([{ detail: { rosterId: a.id, changed: ["studentNo", "name", "email"] } }]);
      expect(JSON.stringify(events)).not.toMatch(/王|v@example/);
      await expect(lib.updateStudent(other, classId, a.id, { studentNo: "2", name: "X", email: "" })).rejects.toThrow();
      await sql("update classes set archived_at = now() where id = $1", [classId]);
      await expect(lib.updateStudent(teacher, classId, a.id, { studentNo: "9", name: "X", email: "" })).rejects.toThrow("班級已封存");
    });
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
