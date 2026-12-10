// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("recording the Google account ID", () => {
  let record: (email: string, sub: string | null) => Promise<void>;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;
  let lines: string[];
  let setLogSink: (sink: ((line: string) => void) | null) => void;

  const subOf = async (email: string) => (await sql("select google_sub from users where email = $1", [email])).rows[0]?.google_sub ?? null;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    record = (await import("../src/lib/google-account")).recordGoogleSub;
    setLogSink = (await import("../src/lib/request-log")).setLogSink;
  });

  beforeEach(async () => {
    await sql("truncate users restart identity cascade");
    await sql("insert into users (email) values ('a@example.com'), ('b@example.com')");
    lines = [];
    setLogSink((line) => lines.push(line));
  });

  afterAll(async () => {
    setLogSink(null);
    await end();
  });

  it("stores the ID of a user who has none", async () => {
    await record("a@example.com", "111");
    expect(await subOf("a@example.com")).toBe("111");
  });

  it("replaces a different ID, since the sign-in is the newer fact", async () => {
    await record("a@example.com", "111");
    await record("a@example.com", "222");
    expect(await subOf("a@example.com")).toBe("222");
  });

  it("keeps what is stored when the profile had no ID", async () => {
    await record("a@example.com", "111");
    await record("a@example.com", null);
    expect(await subOf("a@example.com")).toBe("111");
  });

  it("does not fail, and logs without the values, when another user already holds the ID", async () => {
    // Long enough that a millisecond of the log timestamp cannot contain it by chance.
    const held = "112233445566778899001";
    await record("a@example.com", held);
    await expect(record("b@example.com", held)).resolves.toBeUndefined();
    expect(await subOf("a@example.com")).toBe(held);
    expect(await subOf("b@example.com")).toBeNull();
    const logged = lines.map((l) => JSON.parse(l)).find((l) => l.event === "google_sub_failed");
    expect(logged.message).toBe("database query failed (23505)");
    expect(lines.join("\n")).not.toContain(held);
  });

  it("does nothing for an email that has no user row", async () => {
    await expect(record("nobody@example.com", "333")).resolves.toBeUndefined();
    expect((await sql("select count(*)::int as n from users")).rows[0].n).toBe(2);
  });
});
