// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("accounts that exist only as students", () => {
  let lib: typeof import("../src/lib/student-accounts");
  let classes: typeof import("../src/lib/classes");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;
  let classId: string;
  let n = 0;

  const teacher = { email: "t1@example.com", isAdmin: false };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/student-accounts");
    classes = await import("../src/lib/classes");
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('admin@example.com',true),('s1@example.com',false),('s2@example.com',false),('s3@example.com',false),('new-teacher@example.com',false),('lurker@example.com',false)");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into memberships (user_email, organization_id, role) values ('t1@example.com','o1','viewer')");
    classId = (await classes.createClass(teacher, "Section A")).id;
  });

  afterAll(async () => {
    await end();
  });

  const bind = async (email: string, removed = false) =>
    sql("insert into roster (class_id, student_no, name, invite_hash, bound_email, removed_at) values ($1,$2,$3,md5($4::text),$5,$6)", [classId, `no-${++n}`, `Student ${n}`, `h${n}`, email, removed ? new Date() : null]);

  it("is a bound account that holds no access", async () => {
    await bind("s1@example.com");
    await bind("s2@example.com");
    expect([...(await lib.studentOnlyEmails())].sort()).toEqual(["s1@example.com", "s2@example.com"]);
  });

  it("leaves out an unbound account, such as a teacher who has just signed in and still needs a grant", async () => {
    await bind("s1@example.com");
    const found = await lib.studentOnlyEmails();
    expect(found.has("new-teacher@example.com")).toBe(false);
    expect(found.has("lurker@example.com")).toBe(false);
  });

  it("leaves out an administrator and a member even when bound, as a teacher trying a link is", async () => {
    await bind("admin@example.com");
    await bind("t1@example.com");
    expect((await lib.studentOnlyEmails()).size).toBe(0);
  });

  it("stops counting an account whose student was removed", async () => {
    await bind("s1@example.com", true);
    expect((await lib.studentOnlyEmails()).size).toBe(0);
  });

  it("still counts a student of an archived class", async () => {
    await bind("s1@example.com");
    await sql("update classes set archived_at = now() where id = $1", [classId]);
    expect([...(await lib.studentOnlyEmails())]).toEqual(["s1@example.com"]);
  });

  it("lists an account once however many classes it is bound in", async () => {
    await bind("s1@example.com");
    const second = (await classes.createClass(teacher, "Section B")).id;
    await sql("insert into roster (class_id, student_no, name, invite_hash, bound_email) values ($1,'x','X','hx','s1@example.com')", [second]);
    expect([...(await lib.studentOnlyEmails())]).toEqual(["s1@example.com"]);
  });

  it("counts an account again once a membership is taken away", async () => {
    await bind("t1@example.com");
    expect((await lib.studentOnlyEmails()).size).toBe(0);
    await sql("delete from memberships where user_email = 't1@example.com'");
    expect([...(await lib.studentOnlyEmails())]).toEqual(["t1@example.com"]);
  });
});
