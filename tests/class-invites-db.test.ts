// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { ForbiddenError } from "../src/lib/forbidden";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("invite links and binding", () => {
  let invites: typeof import("../src/lib/class-invites");
  let join: typeof import("../src/lib/class-join");
  let classes: typeof import("../src/lib/classes");
  let admin_: typeof import("../src/lib/class-admin");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;
  let pool: import("pg").Pool;

  const t1 = { email: "t1@example.com", isAdmin: false };
  const t2 = { email: "t2@example.com", isAdmin: false };
  const s1 = "s1@example.com";
  const s2 = "s2@example.com";
  const audit = async (action: string) => (await sql("select actor, detail from audit_events where action = $1 order by id", [action])).rows;
  const hashOf = async (id: string) => String((await sql("select invite_hash from roster where id = $1", [id])).rows[0].invite_hash);

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    invites = await import("../src/lib/class-invites");
    join = await import("../src/lib/class-join");
    classes = await import("../src/lib/classes");
    admin_ = await import("../src/lib/class-admin");
  });

  beforeEach(async () => {
    await sql("truncate users, audit_events, organizations restart identity cascade");
    await sql("insert into users (email, is_admin, google_sub) values ('t1@example.com',false,null),('t2@example.com',false,null),('s1@example.com',false,'sub-1'),('s2@example.com',false,null),('s3@example.com',false,null)");
    await sql("insert into organizations (id, name) values ('o1','Org One')");
    await sql("insert into memberships (user_email, organization_id, role) values ('t1@example.com','o1','viewer'),('t2@example.com','o1','viewer')");
  });

  afterAll(async () => {
    await end();
  });

  const make = async (owner = t1) => (await classes.createClass(owner, "Section A")).id;
  const student = async (classId: string, no: string, name = `Student ${no}`) =>
    String((await sql("insert into roster (class_id, student_no, name, invite_hash) values ($1,$2,$3, md5($4::text)) returning id", [classId, no, name, `${classId}:${no}`])).rows[0].id);
  const codeOf = (made: Awaited<ReturnType<typeof invites.issueInvites>>, no: string) => made.invites.find((i) => i.studentNo === no)!.code;


  /**
   * Holds the class row locked, starts the given work, and waits until every piece of it is stopped on that lock, which is
   * after each has read the link and found it good. Only then is the lock released, so the work runs in the one order that
   * a real race can also produce, every time.
   */
  async function whileClassLocked<T>(classId: string, during: (client: import("pg").PoolClient) => Promise<void>, work: Promise<T>[] | (() => Promise<T>[])) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select id from classes where id = $1 for update", [classId]);
      const running = typeof work === "function" ? work() : work;
      for (let i = 0; i < 100; i++) {
        const waiting = Number((await sql("select count(*) as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%from \"classes\"%for update%'")).rows[0].n);
        if (waiting >= running.length) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (i === 99) throw new Error("the work never reached the lock");
      }
      await during(client);
      await client.query("commit");
      return await Promise.all(running);
    } finally {
      client.release();
    }
  }

  describe("issuing", () => {
    it("stores only the hash of each code, and the code opens exactly that student", async () => {
      const c = await make();
      const [a, b] = [await student(c, "1"), await student(c, "2")];
      const made = await invites.issueInvites(t1, c, null);
      expect(made.invites.map((i) => i.studentNo)).toEqual(["1", "2"]);
      const { hashInviteCode } = await import("../src/lib/invite-code");
      expect(await hashOf(a)).toBe(hashInviteCode(codeOf(made, "1")));
      expect(await hashOf(b)).toBe(hashInviteCode(codeOf(made, "2")));
      expect(await join.lookupInvite(s1, codeOf(made, "1"))).toEqual({ state: "ready", className: "Section A", studentName: "Student 1" });
      expect(JSON.stringify((await sql("select * from roster")).rows)).not.toContain(codeOf(made, "1"));
    });

    it("makes the previous link of a student stop working", async () => {
      const c = await make();
      await student(c, "1");
      const first = await invites.issueInvites(t1, c, null);
      const second = await invites.issueInvites(t1, c, null);
      expect(codeOf(first, "1")).not.toBe(codeOf(second, "1"));
      expect(await join.lookupInvite(s1, codeOf(first, "1"))).toEqual({ state: "invalid" });
      expect((await join.lookupInvite(s1, codeOf(second, "1"))).state).toBe("ready");
    });

    it("leaves bound students alone and counts them when they were chosen", async () => {
      const c = await make();
      const [a, b] = [await student(c, "1"), await student(c, "2")];
      const first = await invites.issueInvites(t1, c, null);
      await join.bindInvite(s1, codeOf(first, "1"));
      const before = await hashOf(a);
      expect(await invites.issueInvites(t1, c, null)).toMatchObject({ skipped: 0, invites: [{ studentNo: "2" }] });
      expect(await invites.issueInvites(t1, c, [a, b])).toMatchObject({ skipped: 1, invites: [{ studentNo: "2" }] });
      expect(await hashOf(a)).toBe(before);
    });

    it("issues nothing, and writes no audit event, when everyone is bound", async () => {
      const c = await make();
      await student(c, "1");
      const first = await invites.issueInvites(t1, c, null);
      await join.bindInvite(s1, codeOf(first, "1"));
      expect(await invites.issueInvites(t1, c, null)).toEqual({ invites: [], skipped: 0 });
      expect(await audit("roster.invite_issue")).toHaveLength(1);
    });

    it("refuses a student of another class, a removed one and an empty or oversized list, changing nothing", async () => {
      const c = await make();
      const other = await make(t2);
      const [a, gone, foreign] = [await student(c, "1"), await student(c, "2"), await student(other, "9")];
      await sql("update roster set removed_at = now() where id = $1", [gone]);
      const before = await hashOf(a);
      for (const ids of [[a, foreign], [a, gone], [], Array.from({ length: 501 }, () => a)]) {
        await expect(invites.issueInvites(t1, c, ids)).rejects.toBeInstanceOf(admin_.ClassAdminError);
      }
      await expect(invites.issueInvites(t1, c, ["not-a-uuid"])).rejects.toBeInstanceOf(admin_.ClassAdminError);
      expect(await hashOf(a)).toBe(before);
      expect(await audit("roster.invite_issue")).toHaveLength(0);
    });

    it("refuses someone who does not teach the class as it does a class that is not there, and an archived class", async () => {
      const c = await make();
      await student(c, "1");
      await expect(invites.issueInvites(t2, c, null)).rejects.toBeInstanceOf(ForbiddenError);
      await admin_.setClassArchived(t1, c, true);
      await expect(invites.issueInvites(t1, c, null)).rejects.toBeInstanceOf(admin_.ClassAdminError);
    });

    it("keeps codes, names and numbers out of the audit log", async () => {
      const c = await make();
      await student(c, "1", "王小明");
      const made = await invites.issueInvites(t1, c, null);
      const log = JSON.stringify((await sql("select * from audit_events")).rows);
      expect(log).not.toContain(codeOf(made, "1"));
      expect(log).not.toContain("王小明");
      expect((await audit("roster.invite_issue"))[0]).toMatchObject({ actor: t1.email, detail: { issued: 1, skipped: 0 } });
    });
  });

  describe("binding", () => {
    it("binds the account, copies its Google ID, and shows the bound state to that account only", async () => {
      const c = await make();
      const id = await student(c, "1");
      const code = codeOf(await invites.issueInvites(t1, c, null), "1");
      expect(await join.bindInvite(s1, code)).toEqual({ state: "bound", className: "Section A", studentName: "Student 1" });
      expect((await sql("select bound_email, bound_sub, bound_at from roster where id = $1", [id])).rows[0]).toMatchObject({ bound_email: s1, bound_sub: "sub-1" });
      expect((await sql("select bound_at from roster where id = $1", [id])).rows[0].bound_at).not.toBeNull();
      expect(await join.lookupInvite(s2, code)).toEqual({ state: "taken" });
    });

    it("binds with no Google ID when the account has none", async () => {
      const c = await make();
      const id = await student(c, "1");
      await join.bindInvite(s2, codeOf(await invites.issueInvites(t1, c, null), "1"));
      expect((await sql("select bound_email, bound_sub from roster where id = $1", [id])).rows[0]).toEqual({ bound_email: s2, bound_sub: null });
    });

    it("is the same on a second visit by the same account, with no second audit event", async () => {
      const c = await make();
      await student(c, "1");
      const code = codeOf(await invites.issueInvites(t1, c, null), "1");
      await join.bindInvite(s1, code);
      expect((await join.bindInvite(s1, code)).state).toBe("bound");
      expect(await audit("roster.bind")).toHaveLength(1);
    });

    it("lets only one of two accounts that reach the same link together bind it", async () => {
      const c = await make();
      const id = await student(c, "1");
      const code = codeOf(await invites.issueInvites(t1, c, null), "1");
      // Both have read the link as free when the lock is let go, so only the update's own condition keeps the second out.
      const results = await whileClassLocked(c, async () => {}, () => [join.bindInvite(s1, code), join.bindInvite(s2, code)]);
      expect(results.map((r) => r.state).sort()).toEqual(["bound", "taken"]);
      const bound = String((await sql("select bound_email from roster where id = $1", [id])).rows[0].bound_email);
      expect([s1, s2]).toContain(bound);
      expect(await audit("roster.bind")).toHaveLength(1);
    });

    it("does not bind a link whose class was archived after the student opened it", async () => {
      const c = await make();
      const id = await student(c, "1");
      const code = codeOf(await invites.issueInvites(t1, c, null), "1");
      const [result] = await whileClassLocked(c, async (locked) => void (await locked.query("update classes set archived_at = now() where id = $1", [c])), () => [join.bindInvite(s1, code)]);
      expect(result).toEqual({ state: "invalid" });
      expect((await sql("select bound_email from roster where id = $1", [id])).rows[0].bound_email).toBeNull();
      expect(await audit("roster.bind")).toHaveLength(0);
    });

    it("does not bind with a link a teacher replaced after the student opened it", async () => {
      const c = await make();
      const id = await student(c, "1");
      const old = codeOf(await invites.issueInvites(t1, c, null), "1");
      const [result] = await whileClassLocked(c, async (locked) => void (await locked.query("update roster set invite_hash = 'replaced' where id = $1", [id])), () => [join.bindInvite(s1, old)]);
      expect(result).toEqual({ state: "invalid" });
      expect((await sql("select bound_email from roster where id = $1", [id])).rows[0].bound_email).toBeNull();
      expect(await audit("roster.bind")).toHaveLength(0);
    });

    it("answers invalid, not an error, for a sign-in whose account was deleted meanwhile", async () => {
      const c = await make();
      const id = await student(c, "1");
      const code = codeOf(await invites.issueInvites(t1, c, null), "1");
      const [result] = await whileClassLocked(c, async (locked) => void (await locked.query("delete from users where email = $1", [s1])), () => [join.bindInvite(s1, code)]);
      expect(result).toEqual({ state: "invalid" });
      expect((await sql("select bound_email from roster where id = $1", [id])).rows[0].bound_email).toBeNull();
    });

    it("does not bind a student removed after the link was opened", async () => {
      const c = await make();
      const id = await student(c, "1");
      const code = codeOf(await invites.issueInvites(t1, c, null), "1");
      const [result] = await whileClassLocked(c, async (locked) => void (await locked.query("update roster set removed_at = now() where id = $1", [id])), () => [join.bindInvite(s1, code)]);
      expect(result).toEqual({ state: "invalid" });
      expect((await sql("select bound_email from roster where id = $1", [id])).rows[0].bound_email).toBeNull();
    });

    it("refuses an account that already holds another student of the same class, but not in another class", async () => {
      const c = await make();
      const other = await make();
      await student(c, "1");
      await student(c, "2");
      await student(other, "1");
      const made = await invites.issueInvites(t1, c, null);
      const madeOther = await invites.issueInvites(t1, other, null);
      await join.bindInvite(s1, codeOf(made, "1"));
      expect(await join.lookupInvite(s1, codeOf(made, "2"))).toEqual({ state: "duplicate" });
      expect(await join.bindInvite(s1, codeOf(made, "2"))).toEqual({ state: "duplicate" });
      expect((await join.bindInvite(s1, codeOf(madeOther, "1"))).state).toBe("bound");
    });

    it("treats unknown, malformed, replaced, removed and archived links all as invalid", async () => {
      const c = await make();
      const [a, b] = [await student(c, "1"), await student(c, "2")];
      const first = await invites.issueInvites(t1, c, null);
      const stale = codeOf(first, "1");
      await invites.issueInvites(t1, c, [a]);
      await sql("update roster set removed_at = now() where id = $1", [b]);
      for (const code of [stale, codeOf(first, "2"), "x".repeat(22), "short", "", "a".repeat(40)]) {
        expect(await join.lookupInvite(s1, code), code).toEqual({ state: "invalid" });
        expect(await join.bindInvite(s1, code), code).toEqual({ state: "invalid" });
      }
      const live = codeOf(await invites.issueInvites(t1, c, [a]), "1");
      await admin_.setClassArchived(t1, c, true);
      expect(await join.bindInvite(s1, live)).toEqual({ state: "invalid" });
      expect((await sql("select bound_email from roster where id = $1", [a])).rows[0].bound_email).toBeNull();
    });

    it("writes the audit event with the row and no account", async () => {
      const c = await make();
      const id = await student(c, "1");
      await join.bindInvite(s1, codeOf(await invites.issueInvites(t1, c, null), "1"));
      const [event] = await audit("roster.bind");
      expect(event).toEqual({ actor: null, detail: { rosterId: id } });
      expect(JSON.stringify((await sql("select * from audit_events")).rows)).not.toContain(s1);
    });
  });

  describe("resetting", () => {
    it("unbinds, replaces the code, and frees the account for a new binding", async () => {
      const c = await make();
      const [a, b] = [await student(c, "1"), await student(c, "2")];
      const first = await invites.issueInvites(t1, c, null);
      await join.bindInvite(s1, codeOf(first, "1"));
      const reset = await invites.resetBindings(t1, c, [a, b]);
      expect(reset).toMatchObject({ skipped: 1, invites: [{ studentNo: "1" }] });
      expect((await sql("select bound_email, bound_sub, bound_at from roster where id = $1", [a])).rows[0]).toEqual({ bound_email: null, bound_sub: null, bound_at: null });
      expect(await join.lookupInvite(s2, codeOf(first, "1"))).toEqual({ state: "invalid" });
      expect((await join.bindInvite(s2, reset.invites[0].code)).state).toBe("bound");
      // The old account is free again and can take another student of the class.
      expect((await join.lookupInvite(s1, codeOf(first, "2"))).state).toBe("ready");
    });

    it("leaves the code of a student who is not bound as it was", async () => {
      const c = await make();
      const a = await student(c, "1");
      const first = await invites.issueInvites(t1, c, null);
      expect(await invites.resetBindings(t1, c, [a])).toEqual({ invites: [], skipped: 1 });
      expect((await join.lookupInvite(s1, codeOf(first, "1"))).state).toBe("ready");
      expect(await audit("roster.reset_binding")).toHaveLength(0);
    });

    it("records the rows, not the people, and refuses an archived class, a foreign student and a stranger", async () => {
      const c = await make();
      const other = await make(t2);
      const [a, foreign] = [await student(c, "1"), await student(other, "9")];
      await join.bindInvite(s1, codeOf(await invites.issueInvites(t1, c, null), "1"));
      await expect(invites.resetBindings(t1, c, [a, foreign])).rejects.toBeInstanceOf(admin_.ClassAdminError);
      await expect(invites.resetBindings(t2, c, [a])).rejects.toBeInstanceOf(ForbiddenError);
      await invites.resetBindings(t1, c, [a]);
      expect((await audit("roster.reset_binding"))[0]).toEqual({ actor: t1.email, detail: { reset: 1, rosterIds: [a] } });
      await join.bindInvite(s1, (await invites.issueInvites(t1, c, null)).invites[0].code);
      await admin_.setClassArchived(t1, c, true);
      await expect(invites.resetBindings(t1, c, [a])).rejects.toBeInstanceOf(admin_.ClassAdminError);
      expect((await sql("select bound_email from roster where id = $1", [a])).rows[0].bound_email).toBe(s1);
    });
  });
});
