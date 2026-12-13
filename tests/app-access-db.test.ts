// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const signedIn = vi.fn();
vi.mock("../src/auth", () => ({ auth: () => signedIn() }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("how a person with Studio access appears in the chat app", () => {
  let lib: typeof import("../src/lib/app-access");
  let actions: typeof import("../src/app/app-access-actions");
  let classes: typeof import("../src/lib/classes");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const teacher = { email: "t1@example.com", isAdmin: false };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/app-access");
    actions = await import("../src/app/app-access-actions");
    classes = await import("../src/lib/classes");
  });

  beforeEach(async () => {
    signedIn.mockReset();
    revalidatePath.mockReset();
    await sql("truncate users, audit_events, organizations, agents restart identity cascade");
    await sql("insert into users (email, is_admin) values ('t1@example.com',false),('admin@example.com',true),('s1@example.com',false),('nobody@example.com',false)");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into projects (id, organization_id, name, active) values ('p1','o1','Proj One',true)");
    await sql("insert into memberships (user_email, organization_id, role) values ('t1@example.com','o1','viewer')");
  });

  afterAll(async () => {
    await end();
  });

  const make = async () => (await classes.createClass(teacher, "Section A")).id;
  const bind = async (classId: string, no: string, email: string) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash, bound_email) values ($1,$2,$3, md5($4::text), $5) returning id", [classId, no, `Student ${no}`, `${classId}:${no}`, email])).rows[0].id);
  const stored = async (email: string) => (await sql("select app_access from users where email = $1", [email])).rows[0].app_access;
  const audits = async () => (await sql("select actor, action, target_type, target_id, detail from audit_events where action = 'user.app_access' order by id")).rows;
  const as = (email: string | null) => signedIn.mockResolvedValue(email ? { user: { email } } : null);

  describe("who has a choice", () => {
    it("is a person with Studio access who is bound to an open class, and starts on full", async () => {
      const c = await make();
      await bind(c, "1", "t1@example.com");
      await bind(c, "2", "admin@example.com");
      expect(await lib.appAccessChoice("t1@example.com")).toEqual({ mode: "full" });
      expect(await lib.appAccessChoice("admin@example.com")).toEqual({ mode: "full" });
    });

    it("is nobody else: a student alone, someone not bound, someone unknown", async () => {
      const c = await make();
      await bind(c, "1", "s1@example.com");
      expect(await lib.appAccessChoice("s1@example.com")).toBeNull();
      expect(await lib.appAccessChoice("t1@example.com")).toBeNull();
      expect(await lib.appAccessChoice("admin@example.com")).toBeNull();
      expect(await lib.appAccessChoice("nobody@example.com")).toBeNull();
      expect(await lib.appAccessChoice("ghost@example.com")).toBeNull();
    });

    it("ends when the student is removed or the class is archived, and returns with the stored value", async () => {
      const c = await make();
      const row = await bind(c, "1", "t1@example.com");
      await lib.setAppAccess("t1@example.com", "class");
      await sql("update roster set removed_at = now() where id = $1", [row]);
      expect(await lib.appAccessChoice("t1@example.com")).toBeNull();
      await sql("update roster set removed_at = null where id = $1", [row]);
      await sql("update classes set archived_at = now() where id = $1", [c]);
      expect(await lib.appAccessChoice("t1@example.com")).toBeNull();
      await sql("update classes set archived_at = null where id = $1", [c]);
      expect(await lib.appAccessChoice("t1@example.com")).toEqual({ mode: "class" });
    });
  });

  describe("setting it", () => {
    it("stores the choice, writes one audit event naming who and from what to what, and is idempotent", async () => {
      const c = await make();
      await bind(c, "1", "t1@example.com");
      expect(await lib.setAppAccess("t1@example.com", "class")).toEqual({ mode: "class", changed: true });
      expect(await stored("t1@example.com")).toBe("class");
      expect(await audits()).toEqual([{ actor: "t1@example.com", action: "user.app_access", target_type: "user", target_id: "t1@example.com", detail: { from: "full", to: "class" } }]);
      expect(await lib.setAppAccess("t1@example.com", "class")).toEqual({ mode: "class", changed: false });
      expect(await audits()).toHaveLength(1);
      expect(await lib.setAppAccess("t1@example.com", "full")).toEqual({ mode: "full", changed: true });
      expect((await audits()).map((a) => a.detail)).toEqual([{ from: "full", to: "class" }, { from: "class", to: "full" }]);
    });

    it("is refused, and writes nothing, for someone with no choice", async () => {
      const c = await make();
      await bind(c, "1", "s1@example.com");
      for (const email of ["s1@example.com", "t1@example.com", "nobody@example.com", "ghost@example.com"]) {
        await expect(lib.setAppAccess(email, "class")).rejects.toThrow("forbidden");
      }
      expect(await stored("s1@example.com")).toBe("full");
      expect(await stored("t1@example.com")).toBe("full");
      expect(await audits()).toEqual([]);
    });

    it("is refused for a value that is not one of the two, and the database refuses it too", async () => {
      const c = await make();
      await bind(c, "1", "t1@example.com");
      for (const bad of ["", "FULL", "student", null, undefined, 1, { mode: "class" }, ["class"]]) {
        await expect(lib.setAppAccess("t1@example.com", bad)).rejects.toThrow("invalid app access");
      }
      expect(await stored("t1@example.com")).toBe("full");
      await expect(sql("update users set app_access = 'student' where email = 't1@example.com'")).rejects.toThrow();
      await expect(sql("update users set app_access = null where email = 't1@example.com'")).rejects.toThrow();
    });

    it("lets two requests at once leave one event, not two", async () => {
      const c = await make();
      await bind(c, "1", "t1@example.com");
      for (let round = 0; round < 5; round++) {
        await sql("update users set app_access = 'full' where email = 't1@example.com'");
        await sql("delete from audit_events");
        const results = await Promise.all(Array.from({ length: 8 }, () => lib.setAppAccess("t1@example.com", "class")));
        expect(results.filter((r) => r.changed)).toHaveLength(1);
        expect(await audits()).toHaveLength(1);
      }
    });
  });

  describe("the server action", () => {
    it("works for the signed-in person only, ignoring who the request says, and refreshes the pages", async () => {
      const c = await make();
      await bind(c, "1", "t1@example.com");
      await bind(c, "2", "admin@example.com");
      as("T1@Example.com");
      expect(await actions.setAppAccessAction("class")).toEqual({ ok: true, data: { mode: "class", changed: true } });
      expect(await stored("t1@example.com")).toBe("class");
      expect(await stored("admin@example.com")).toBe("full");
      expect(revalidatePath).toHaveBeenCalledWith("/", "layout");
    });

    it("refuses someone who is signed out, a student alone, someone not bound and a bad value", async () => {
      const c = await make();
      await bind(c, "1", "s1@example.com");
      as(null);
      expect(await actions.setAppAccessAction("class")).toEqual({ ok: false, error: "沒有權限" });
      signedIn.mockResolvedValue({});
      expect(await actions.setAppAccessAction("class")).toEqual({ ok: false, error: "沒有權限" });
      as("s1@example.com");
      expect(await actions.setAppAccessAction("class")).toEqual({ ok: false, error: "沒有權限" });
      as("t1@example.com");
      expect(await actions.setAppAccessAction("class")).toEqual({ ok: false, error: "沒有權限" });
      await bind(c, "2", "t1@example.com");
      expect(await actions.setAppAccessAction("student")).toMatchObject({ ok: false });
      expect(await actions.setAppAccessAction(undefined)).toMatchObject({ ok: false });
      expect(await stored("t1@example.com")).toBe("full");
      expect(await stored("s1@example.com")).toBe("full");
      expect(revalidatePath).not.toHaveBeenCalled();
      expect(await audits()).toEqual([]);
    });

    it("refuses once the student is removed from the class", async () => {
      const c = await make();
      const row = await bind(c, "1", "t1@example.com");
      await sql("update roster set removed_at = now() where id = $1", [row]);
      as("t1@example.com");
      expect(await actions.setAppAccessAction("class")).toEqual({ ok: false, error: "沒有權限" });
      expect(await stored("t1@example.com")).toBe("full");
    });
  });
});
