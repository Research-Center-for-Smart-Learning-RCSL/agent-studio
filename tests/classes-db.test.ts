// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The real generator, except where a test wants to force a collision.
vi.mock("../src/lib/class-code", async (original) => {
  const real = await original<typeof import("../src/lib/class-code")>();
  return { ...real, newClassCode: vi.fn(real.newClassCode) };
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("classes", () => {
  let lib: typeof import("../src/lib/classes");
  let newClassCode: ReturnType<typeof vi.fn>;
  let CLASS_CODE_PATTERN: RegExp;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t@example.com", isAdmin: false };
  const other = { email: "o@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const names = async (viewer: typeof teacher, scope: "mine" | "all") => (await lib.listClasses(viewer, scope)).map((c) => c.name);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/classes");
    const codes = await import("../src/lib/class-code");
    newClassCode = codes.newClassCode as never;
    CLASS_CODE_PATTERN = codes.CLASS_CODE_PATTERN;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events restart identity cascade");
    await sql("insert into users (email) values ('t@example.com'), ('o@example.com'), ('a@example.com')");
    vi.mocked(newClassCode).mockClear();
  });

  afterAll(async () => {
    await end();
  });

  it("creates a class its creator teaches, with a code and an audit record", async () => {
    const created = await lib.createClass(teacher, "Section A");
    expect(created.classCode).toMatch(CLASS_CODE_PATTERN);
    expect((await sql("select teacher_email from class_teachers where class_id = $1", [created.id])).rows).toEqual([{ teacher_email: "t@example.com" }]);
    const audit = (await sql("select actor, action, target_id, detail from audit_events where target_type = 'class'")).rows;
    expect(audit).toEqual([{ actor: "t@example.com", action: "class.create", target_id: created.id, detail: { name: "Section A" } }]);
  });

  it("draws another code when one is taken, and gives up after five collisions", async () => {
    await lib.createClass(teacher, "First");
    const taken = (await sql("select class_code from classes")).rows[0].class_code as string;
    const draw = vi.mocked(newClassCode);
    draw.mockReturnValueOnce(taken).mockReturnValueOnce(taken).mockReturnValueOnce("NEWCDE");
    expect((await lib.createClass(teacher, "Second")).classCode).toBe("NEWCDE");

    draw.mockReturnValue(taken);
    await expect(lib.createClass(teacher, "Third")).rejects.toThrow("無法產生班級代碼");
    // The failed attempts left nothing behind.
    expect((await sql("select name from classes order by name")).rows.map((r) => r.name)).toEqual(["First", "Second"]);
    draw.mockReset();
  });

  it("lists only the classes a person teaches, newest first", async () => {
    await lib.createClass(teacher, "Old");
    await lib.createClass(other, "Theirs");
    await lib.createClass(teacher, "New");
    await sql("update classes set created_at = created_at - interval '1 day' where name = 'Old'");
    expect(await names(teacher, "mine")).toEqual(["New", "Old"]);
    expect(await names(other, "mine")).toEqual(["Theirs"]);
  });

  it("shows an administrator every class only when asked, and never to anyone else", async () => {
    await lib.createClass(teacher, "T");
    await lib.createClass(admin, "A");
    expect(await names(admin, "mine")).toEqual(["A"]);
    expect((await names(admin, "all")).sort()).toEqual(["A", "T"]);
    expect(await names(teacher, "all")).toEqual(["T"]);
  });

  it("leaves out an archived class", async () => {
    const { id } = await lib.createClass(teacher, "Gone");
    await lib.createClass(teacher, "Kept");
    await sql("update classes set archived_at = now() where id = $1", [id]);
    expect(await names(teacher, "mine")).toEqual(["Kept"]);
    expect(await names(admin, "all")).toEqual(["Kept"]);
  });

  it("counts the students not removed, and how many of them are bound", async () => {
    const { id } = await lib.createClass(teacher, "C");
    const add = (no: string, hash: string, email: string | null, removed = false) =>
      sql("insert into roster (class_id, student_no, name, invite_hash, bound_email, removed_at) values ($1, $2, 'N', $3, $4, $5)", [id, no, hash, email, removed ? new Date() : null]);
    await add("1", "h1", null);
    await add("2", "h2", "o@example.com");
    await add("3", "h3", "a@example.com", true);
    await add("4", "h4", null, true);
    // Every way of reading a class must count the same: the queries differ in whether they join, and that once
    // changed what the column references in the counting subqueries meant.
    const counted = (c: { students: number; bound: number } | null | undefined) => ({ students: c?.students, bound: c?.bound });
    expect(counted((await lib.listClasses(teacher, "mine"))[0])).toEqual({ students: 2, bound: 1 });
    expect(counted((await lib.listClasses(admin, "all"))[0])).toEqual({ students: 2, bound: 1 });
    expect(counted(await lib.getClass(teacher, id))).toEqual({ students: 2, bound: 1 });
    expect(counted(await lib.getClass(admin, id))).toEqual({ students: 2, bound: 1 });
  });

  it("returns a class to a teacher of it and to an administrator, and to nobody else", async () => {
    const { id } = await lib.createClass(teacher, "C");
    expect((await lib.getClass(teacher, id))?.name).toBe("C");
    expect((await lib.getClass(admin, id))?.name).toBe("C");
    // Ids that are not uuids, even ones of the right length, find nothing instead of making the database raise.
    for (const bad of ["-".repeat(36), "0".repeat(36), "not-an-id", "", "11111111-1111-1111-1111-11111111111g"]) {
      expect(await lib.getClass(admin, bad), bad).toBeNull();
    }
    expect(await lib.getClass(other, id)).toBeNull();
  });

  it("treats a malformed or unknown id as not found rather than an error", async () => {
    expect(await lib.getClass(admin, "not-an-id")).toBeNull();
    expect(await lib.getClass(admin, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});
