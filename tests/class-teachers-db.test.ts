// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("class teachers", () => {
  let lib: typeof import("../src/lib/class-teachers");
  let classes: typeof import("../src/lib/classes");
  let admin_: typeof import("../src/lib/class-admin");
  let ForbiddenError: typeof import("../src/lib/forbidden").ForbiddenError;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const t1 = { email: "t1@example.com", isAdmin: false };
  const t2 = { email: "t2@example.com", isAdmin: false };
  const stranger = { email: "s@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const emails = async (viewer: typeof t1, id: string) => (await lib.listTeachers(viewer, id)).map((t) => t.email);
  const audit = async (action: string) => (await sql("select actor, detail from audit_events where action = $1 order by id", [action])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/class-teachers");
    classes = await import("../src/lib/classes");
    admin_ = await import("../src/lib/class-admin");
    ForbiddenError = (await import("../src/lib/forbidden")).ForbiddenError;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations restart identity cascade");
    await sql("insert into users (email, name, is_admin) values ('t1@example.com','One',false),('t2@example.com','Two',false),('s@example.com','Student',false),('a@example.com','Admin',true),('nomember@example.com',null,false)");
    await sql("insert into organizations (id, name) values ('org1','Org One')");
    // A membership is what makes someone able to teach; s, nomember and the administrator have none.
    await sql("insert into memberships (user_email, organization_id, role) values ('t1@example.com','org1','viewer'),('t2@example.com','org1','viewer')");
  });

  afterAll(async () => {
    await end();
  });

  const make = async () => (await classes.createClass(t1, "Section A")).id;

  it("lists the teachers of a class with their names, the creator first", async () => {
    const id = await make();
    await lib.addTeacher(t1, id, "t2@example.com");
    expect(await lib.listTeachers(t1, id)).toMatchObject([{ email: "t1@example.com", name: "One" }, { email: "t2@example.com", name: "Two" }]);
  });

  it("adds a member, who then sees the class, and records it with the email and no more", async () => {
    const id = await make();
    expect(await classes.getClass(t2, id)).toBeNull();
    expect(await lib.addTeacher(t1, id, "t2@example.com")).toEqual({ added: true, email: "t2@example.com" });
    expect((await classes.getClass(t2, id))?.id).toBe(id);
    expect(await audit("class.teacher_add")).toEqual([{ actor: "t1@example.com", detail: { teacher: "t2@example.com" } }]);
  });

  it("takes the email however it is typed", async () => {
    const id = await make();
    expect((await lib.addTeacher(t1, id, "  T2@Example.COM ")).email).toBe("t2@example.com");
  });

  it("adds an administrator who holds no membership", async () => {
    const id = await make();
    expect((await lib.addTeacher(t1, id, "a@example.com")).added).toBe(true);
  });

  it("refuses an account without a membership and an email with no account, with the same message", async () => {
    const id = await make();
    const messages: string[] = [];
    for (const email of ["s@example.com", "nomember@example.com", "nobody@example.com"]) {
      await lib.addTeacher(t1, id, email).catch((error: Error) => messages.push(error.message));
    }
    expect(messages).toEqual(Array(3).fill("找不到這個帳號，或對方還不能使用班級功能"));
    expect(await emails(t1, id)).toEqual(["t1@example.com"]);
    expect(await audit("class.teacher_add")).toEqual([]);
  });

  it("refuses something that is not an email without a lookup", async () => {
    const id = await make();
    await expect(lib.addTeacher(t1, id, "not an email")).rejects.toThrow("請輸入有效的電子郵件");
  });

  it("does nothing, and records nothing, for someone who already teaches the class", async () => {
    const id = await make();
    expect(await lib.addTeacher(t1, id, "t1@example.com")).toEqual({ added: false, email: "t1@example.com" });
    await lib.addTeacher(t1, id, "t2@example.com");
    expect((await lib.addTeacher(t1, id, "t2@example.com")).added).toBe(false);
    expect(await audit("class.teacher_add")).toHaveLength(1);
  });

  it("removes a teacher, who then no longer sees the class, and records it", async () => {
    const id = await make();
    await lib.addTeacher(t1, id, "t2@example.com");
    expect(await lib.removeTeacher(t1, id, "t2@example.com")).toEqual({ removed: true });
    expect(await classes.getClass(t2, id)).toBeNull();
    expect(await audit("class.teacher_remove")).toEqual([{ actor: "t1@example.com", detail: { teacher: "t2@example.com" } }]);
  });

  it("removing someone who does not teach the class changes nothing", async () => {
    const id = await make();
    expect(await lib.removeTeacher(t1, id, "t2@example.com")).toEqual({ removed: false });
    expect(await audit("class.teacher_remove")).toEqual([]);
  });

  it("never removes the last teacher, not even the person asking to remove themselves", async () => {
    const id = await make();
    await expect(lib.removeTeacher(t1, id, "t1@example.com")).rejects.toThrow("班級至少要有一位老師");
    expect(await emails(t1, id)).toEqual(["t1@example.com"]);
    // An administrator can reach the class but cannot empty it either.
    await expect(lib.removeTeacher(admin, id, "t1@example.com")).rejects.toThrow("班級至少要有一位老師");
  });

  it("lets a teacher leave while another remains", async () => {
    const id = await make();
    await lib.addTeacher(t1, id, "t2@example.com");
    expect(await lib.removeTeacher(t1, id, "t1@example.com")).toEqual({ removed: true });
    expect(await emails(t2, id)).toEqual(["t2@example.com"]);
    await expect(lib.listTeachers(t1, id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses everything for a stranger as if the class did not exist, and changes nothing", async () => {
    const id = await make();
    await expect(lib.listTeachers(stranger, id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(lib.addTeacher(stranger, id, "t2@example.com")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(lib.removeTeacher(stranger, id, "t1@example.com")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(lib.addTeacher(t2, id, "t2@example.com")).rejects.toBeInstanceOf(ForbiddenError);
    expect(await emails(t1, id)).toEqual(["t1@example.com"]);
  });

  it("lets an administrator manage the teachers of a class they do not teach", async () => {
    const id = await make();
    await lib.addTeacher(admin, id, "t2@example.com");
    expect(await emails(admin, id)).toEqual(["t1@example.com", "t2@example.com"]);
    expect((await audit("class.teacher_add"))[0]).toMatchObject({ actor: "a@example.com" });
  });

  it("refuses to change the teachers of an archived class, and a teacher can still see who they are", async () => {
    const id = await make();
    await lib.addTeacher(t1, id, "t2@example.com");
    await admin_.setClassArchived(t1, id, true);
    await expect(lib.addTeacher(t1, id, "a@example.com")).rejects.toThrow("班級已封存");
    await expect(lib.removeTeacher(t1, id, "t2@example.com")).rejects.toThrow("班級已封存");
    expect(await emails(t1, id)).toEqual(["t1@example.com", "t2@example.com"]);
  });

  it("removes the teacher rows with the user, and keeps the class", async () => {
    const id = await make();
    await lib.addTeacher(t1, id, "t2@example.com");
    await sql("delete from users where email = 't2@example.com'");
    expect(await emails(t1, id)).toEqual(["t1@example.com"]);
  });

  // The class row is locked while the teachers are counted. Another connection holds an uncommitted removal of the
  // other teacher: a call that does not lock counts two teachers and removes the one that is left, leaving none.
  it("counts the teachers after waiting for a change in progress, so the class is never left with none", async () => {
    const id = await make();
    await lib.addTeacher(t1, id, "t2@example.com");
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("select 1 from classes where id = $1 for update", [id]);
      await conn.query("delete from class_teachers where class_id = $1 and teacher_email = 't2@example.com'", [id]);
      const pending = lib.removeTeacher(t1, id, "t1@example.com").then(() => "removed", (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await pending).toBe("班級至少要有一位老師");
      expect(await emails(t1, id)).toEqual(["t1@example.com"]);
    } finally {
      conn.release();
      await holder.end();
    }
  });
});
