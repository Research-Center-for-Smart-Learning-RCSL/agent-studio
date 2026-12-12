// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/class-code", async (original) => {
  const real = await original<typeof import("../src/lib/class-code")>();
  return { ...real, newClassCode: vi.fn(real.newClassCode) };
});

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("class administration", () => {
  let admin_: typeof import("../src/lib/class-admin");
  let lib: typeof import("../src/lib/classes");
  let newClassCode: ReturnType<typeof vi.fn>;
  let realNewClassCode: () => string;
  let CLASS_CODE_PATTERN: RegExp;
  let ForbiddenError: typeof import("../src/lib/forbidden").ForbiddenError;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t@example.com", isAdmin: false };
  const other = { email: "o@example.com", isAdmin: false };
  const admin = { email: "a@example.com", isAdmin: true };
  const settings = { name: "Section A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text", "next_button", "touch", "attachment"] as never };
  const audit = async (action: string) => (await sql("select actor, detail from audit_events where action = $1 order by id", [action])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    admin_ = await import("../src/lib/class-admin");
    lib = await import("../src/lib/classes");
    ForbiddenError = (await import("../src/lib/forbidden")).ForbiddenError;
    const codes = await import("../src/lib/class-code");
    newClassCode = codes.newClassCode as never;
    realNewClassCode = (await vi.importActual<typeof import("../src/lib/class-code")>("../src/lib/class-code")).newClassCode;
    CLASS_CODE_PATTERN = codes.CLASS_CODE_PATTERN;
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events restart identity cascade");
    await sql("insert into users (email) values ('t@example.com'), ('o@example.com'), ('a@example.com')");
    vi.mocked(newClassCode).mockReset().mockImplementation(realNewClassCode);
  });

  afterAll(async () => {
    await end();
  });

  const make = async (name = "Section A") => (await lib.createClass(teacher, name)).id;

  describe("settings", () => {
    // The default lives twice, in the migration and in the code. A new class takes the database's, so they must agree.
    it("gives a new class the counted inputs the code names as the default, and only inputs a student chooses", async () => {
      const { DEFAULT_COUNTED_INPUTS, CLASS_INPUT_KINDS } = await import("../src/lib/class-settings");
      const id = await make();
      expect((await lib.getClass(teacher, id))?.countedInputs).toEqual([...DEFAULT_COUNTED_INPUTS]);
      expect(DEFAULT_COUNTED_INPUTS).toEqual([...CLASS_INPUT_KINDS]);
      const stored = (await sql("select counted_inputs from classes where id = $1", [id])).rows[0].counted_inputs as string[];
      expect(stored).not.toContain("next_step");
      expect(stored).not.toContain("timeout");
    });

    it("stores every field and reads it back through getClass", async () => {
      const id = await make();
      const input = { name: "Renamed", redThreshold: 2, yellowThreshold: 9, statsFrom: "2026-02-01", statsTo: "2026-06-30", countedInputs: ["text", "touch"] as never };
      expect((await admin_.updateClassSettings(teacher, id, input)).changed.sort()).toEqual(["countedInputs", "name", "redThreshold", "statsFrom", "statsTo", "yellowThreshold"]);
      const row = await lib.getClass(teacher, id);
      expect(row).toMatchObject({ name: "Renamed", redThreshold: 2, yellowThreshold: 9, statsFrom: "2026-02-01", statsTo: "2026-06-30", countedInputs: ["text", "touch"] });
    });

    it("reports and records only what changed, and writes nothing when nothing did", async () => {
      const id = await make();
      expect((await admin_.updateClassSettings(teacher, id, settings)).changed).toEqual([]);
      expect(await audit("class.update")).toEqual([]);
      expect((await admin_.updateClassSettings(teacher, id, { ...settings, redThreshold: 1 })).changed).toEqual(["redThreshold"]);
      expect(await audit("class.update")).toEqual([{ actor: "t@example.com", detail: { changed: ["redThreshold"] } }]);
    });

    it("keeps names and dates out of the audit record", async () => {
      const id = await make();
      await admin_.updateClassSettings(teacher, id, { ...settings, name: "Secret Name", statsFrom: "2026-01-01" });
      expect(JSON.stringify(await audit("class.update"))).not.toMatch(/Secret|2026-01-01/);
    });

    it("refuses a class the person does not teach as if it did not exist, and changes nothing", async () => {
      const id = await make();
      await expect(admin_.updateClassSettings(other, id, { ...settings, name: "Hijacked" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(admin_.updateClassSettings(other, "00000000-0000-0000-0000-000000000000", settings)).rejects.toBeInstanceOf(ForbiddenError);
      expect((await lib.getClass(teacher, id))?.name).toBe("Section A");
      expect(await audit("class.update")).toEqual([]);
    });

    it("lets an administrator change a class they do not teach", async () => {
      const id = await make();
      await admin_.updateClassSettings(admin, id, { ...settings, name: "By admin" });
      expect((await lib.getClass(teacher, id))?.name).toBe("By admin");
      expect((await audit("class.update"))[0].actor).toBe("a@example.com");
    });

    it("lets the database refuse what validation would, so a bypass cannot store it", async () => {
      const id = await make();
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, redThreshold: 5, yellowThreshold: 4 })).rejects.toThrow();
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, statsFrom: "2026-03-02", statsTo: "2026-03-01" })).rejects.toThrow();
      expect(await lib.getClass(teacher, id)).toMatchObject({ redThreshold: 3, yellowThreshold: 6, statsFrom: null });
    });

    it("refuses an archived class and leaves it as it was", async () => {
      const id = await make();
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.updateClassSettings(teacher, id, { ...settings, name: "Late" })).rejects.toThrow("班級已封存");
      expect((await lib.getClass(teacher, id))?.name).toBe("Section A");
    });
  });

  describe("class code", () => {
    it("draws a new code, the old one is gone, and it is recorded without either code", async () => {
      const id = await make();
      const before = (await lib.getClass(teacher, id))!.classCode;
      const { classCode } = await admin_.resetClassCode(teacher, id);
      expect(classCode).toMatch(CLASS_CODE_PATTERN);
      expect(classCode).not.toBe(before);
      expect((await lib.getClass(teacher, id))!.classCode).toBe(classCode);
      expect((await sql("select count(*)::int as n from classes where class_code = $1", [before])).rows[0].n).toBe(0);
      expect(JSON.stringify(await audit("class.reset_code"))).not.toContain(before);
      expect(await audit("class.reset_code")).toEqual([{ actor: "t@example.com", detail: {} }]);
    });

    it("draws again when the code is taken, and gives up after five collisions without changing the class", async () => {
      const id = await make();
      const taken = (await lib.getClass(teacher, await make("Second")))!.classCode;
      const before = (await lib.getClass(teacher, id))!.classCode;
      const draw = vi.mocked(newClassCode);
      draw.mockReturnValueOnce(taken).mockReturnValueOnce(taken).mockReturnValueOnce("NEWCDE");
      expect((await admin_.resetClassCode(teacher, id)).classCode).toBe("NEWCDE");
      draw.mockReset().mockReturnValue(taken);
      await expect(admin_.resetClassCode(teacher, id)).rejects.toThrow("無法產生班級代碼");
      expect((await lib.getClass(teacher, id))!.classCode).toBe("NEWCDE");
      expect(before).not.toBe("NEWCDE");
    });

    it("is refused for a stranger and for an archived class", async () => {
      const id = await make();
      const before = (await lib.getClass(teacher, id))!.classCode;
      await expect(admin_.resetClassCode(other, id)).rejects.toBeInstanceOf(ForbiddenError);
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.resetClassCode(teacher, id)).rejects.toThrow("班級已封存");
      expect((await lib.getClass(teacher, id))!.classCode).toBe(before);
      expect(await audit("class.reset_code")).toEqual([]);
    });
  });

  describe("archive", () => {
    it("moves a class between the active and the archived list, and restoring brings it back", async () => {
      const id = await make();
      expect(await admin_.setClassArchived(teacher, id, true)).toEqual({ changed: true });
      expect((await lib.listClasses(teacher, "mine")).map((c) => c.id)).toEqual([]);
      expect((await lib.listClasses(teacher, "mine", "archived")).map((c) => c.id)).toEqual([id]);
      expect(await admin_.setClassArchived(teacher, id, false)).toEqual({ changed: true });
      expect((await lib.listClasses(teacher, "mine")).map((c) => c.id)).toEqual([id]);
      expect(await lib.listClasses(teacher, "mine", "archived")).toEqual([]);
      expect((await sql("select action from audit_events where action in ('class.archive','class.restore') order by id")).rows.map((r) => r.action)).toEqual(["class.archive", "class.restore"]);
    });

    it("does nothing, and records nothing, when the class is already in that state", async () => {
      const id = await make();
      expect(await admin_.setClassArchived(teacher, id, false)).toEqual({ changed: false });
      await admin_.setClassArchived(teacher, id, true);
      expect(await admin_.setClassArchived(teacher, id, true)).toEqual({ changed: false });
      expect(await audit("class.archive")).toHaveLength(1);
      expect(await audit("class.restore")).toEqual([]);
    });

    it("is refused for a stranger, who also cannot see it among the archived", async () => {
      const id = await make();
      await expect(admin_.setClassArchived(other, id, true)).rejects.toBeInstanceOf(ForbiddenError);
      await admin_.setClassArchived(teacher, id, true);
      await expect(admin_.setClassArchived(other, id, false)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await lib.listClasses(other, "mine", "archived")).toEqual([]);
      expect((await lib.listClasses(admin, "all", "archived")).map((c) => c.id)).toEqual([id]);
      expect(await lib.listClasses(admin, "mine", "archived")).toEqual([]);
    });

    it("keeps the roster and the code of an archived class", async () => {
      const id = await make();
      await sql("insert into roster (class_id, student_no, name, invite_hash) values ($1, '1', 'A', 'h-a')", [id]);
      const code = (await lib.getClass(teacher, id))!.classCode;
      await admin_.setClassArchived(teacher, id, true);
      expect(await lib.getClass(teacher, id)).toMatchObject({ classCode: code, students: 1 });
    });
  });

  // Another connection holds an uncommitted change to the class row while the call starts. A call that locks the row
  // waits for it and then sees the committed state; one that does not has already read the old state and acts on it.
  it("waits for a change in progress and acts on the state after it, not the one it started from", async () => {
    const id = await make();
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("update classes set archived_at = now() where id = $1", [id]);
      const pending = admin_.setClassArchived(teacher, id, true);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await pending).toEqual({ changed: false });
      expect(await audit("class.archive")).toEqual([]);
    } finally {
      conn.release();
      await holder.end();
    }
  });

  it("does the same for a settings change: it is refused once the class has been archived meanwhile", async () => {
    const id = await make();
    const { Pool } = await import("pg");
    const holder = new Pool({ connectionString: url, max: 1 });
    const conn = await holder.connect();
    try {
      await conn.query("begin");
      await conn.query("update classes set archived_at = now() where id = $1", [id]);
      const pending = admin_.updateClassSettings(teacher, id, { ...settings, name: "Too late" });
      const outcome = pending.then(() => "done", (error: Error) => error.message);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await conn.query("commit");
      expect(await outcome).toContain("班級已封存");
      expect((await sql("select name from classes where id = $1", [id])).rows[0].name).toBe("Section A");
    } finally {
      conn.release();
      await holder.end();
    }
  });
});
