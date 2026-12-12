// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties users, organizations and everything that references them, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CLASS_INPUT_KINDS, DEFAULT_RED_THRESHOLD, DEFAULT_YELLOW_THRESHOLD } from "../src/lib/class-settings";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("class tables", () => {
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const rejects = async (text: string, params: unknown[], constraint: string) => {
    await expect(sql(text, params)).rejects.toMatchObject({ constraint });
  };
  const newClass = async (name: string, code: string) =>
    (await sql("insert into classes (name, class_code) values ($1, $2) returning id", [name, code])).rows[0].id as string;
  const newStudent = async (classId: string, no: string, hash: string, email: string | null = null) =>
    (
      await sql("insert into roster (class_id, student_no, name, invite_hash, bound_email) values ($1, $2, 'N', $3, $4) returning id", [
        classId,
        no,
        hash,
        email,
      ])
    ).rows[0].id as string;
  const count = async (table: string) => Number((await sql(`select count(*) as n from ${table}`)).rows[0].n);

  beforeAll(async () => {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
  });

  beforeEach(async () => {
    await sql("truncate users, organizations restart identity cascade");
    await sql("insert into users (email) values ('t@example.com'), ('s@example.com'), ('s2@example.com')");
  });

  afterAll(async () => {
    await end();
  });

  it("defaults to the documented thresholds and counts every kind of input", async () => {
    const id = await newClass("A", "CODE1");
    const row = (await sql("select * from classes where id = $1", [id])).rows[0];
    expect(row.red_threshold).toBe(DEFAULT_RED_THRESHOLD);
    expect(row.yellow_threshold).toBe(DEFAULT_YELLOW_THRESHOLD);
    expect(row.counted_inputs).toEqual([...CLASS_INPUT_KINDS]);
    expect(row.stats_from).toBeNull();
    expect(row.archived_at).toBeNull();
  });

  it("rejects a yellow threshold below the red one, and a negative red", async () => {
    await rejects("insert into classes (name, class_code, red_threshold, yellow_threshold) values ('A', 'C1', 5, 4)", [], "classes_thresholds_ordered");
    await rejects("insert into classes (name, class_code, red_threshold, yellow_threshold) values ('A', 'C2', -1, 4)", [], "classes_thresholds_ordered");
    await sql("insert into classes (name, class_code, red_threshold, yellow_threshold) values ('A', 'C3', 4, 4)");
  });

  it("rejects a period that ends before it starts, and accepts an open end", async () => {
    await rejects("insert into classes (name, class_code, stats_from, stats_to) values ('A', 'C1', '2026-12-02', '2026-12-01')", [], "classes_period_ordered");
    await sql("insert into classes (name, class_code, stats_from) values ('A', 'C2', '2026-12-02')");
    await sql("insert into classes (name, class_code, stats_from, stats_to) values ('A', 'C3', '2026-12-02', '2026-12-02')");
  });

  it("keeps class codes unique across classes", async () => {
    await newClass("A", "SAME");
    await rejects("insert into classes (name, class_code) values ('B', 'SAME')", [], "classes_class_code_uq");
  });

  it("keeps a student number unique within a class only while the row is not removed", async () => {
    const a = await newClass("A", "CA");
    const b = await newClass("B", "CB");
    const first = await newStudent(a, "001", "h1");
    await newStudent(b, "001", "h2");
    await rejects("insert into roster (class_id, student_no, name, invite_hash) values ($1, '001', 'N', 'h3')", [a], "roster_active_student_no_uq");
    await sql("update roster set removed_at = now() where id = $1", [first]);
    await newStudent(a, "001", "h3");
  });

  it("allows many unbound rows but binds an account to one active row per class", async () => {
    const a = await newClass("A", "CA");
    const b = await newClass("B", "CB");
    await newStudent(a, "001", "h1");
    await newStudent(a, "002", "h2");
    const bound = await newStudent(a, "003", "h3", "s@example.com");
    await rejects("insert into roster (class_id, student_no, name, invite_hash, bound_email) values ($1, '004', 'N', 'h4', 's@example.com')", [a], "roster_active_bound_email_uq");
    await newStudent(b, "001", "h5", "s@example.com");
    await sql("update roster set removed_at = now() where id = $1", [bound]);
    await newStudent(a, "004", "h6", "s@example.com");
  });

  it("keeps invite code hashes unique across classes", async () => {
    const a = await newClass("A", "CA");
    const b = await newClass("B", "CB");
    await newStudent(a, "001", "dup");
    await rejects("insert into roster (class_id, student_no, name, invite_hash) values ($1, '001', 'N', 'dup')", [b], "roster_invite_hash_uq");
  });

  it("only lets a class use agents that exist", async () => {
    const id = await newClass("A", "CA");
    await rejects("insert into class_agents (class_id, agent_id) values ($1, 'agt_missing')", [id], "class_agents_agent_id_agents_id_fk");
    await sql("insert into organizations (id, name) values ('org-1', 'O')");
    await sql("insert into projects (id, organization_id, name) values ('proj_1', 'org-1', 'P')");
    await sql("insert into agents (id, project_id, name) values ('agt_1', 'proj_1', 'Agent')");
    await sql("insert into class_agents (class_id, agent_id) values ($1, 'agt_1')", [id]);
    await rejects("insert into class_agents (class_id, agent_id) values ($1, 'agt_1')", [id], "class_agents_class_id_agent_id_pk");
  });

  it("deleting a class deletes its teachers, roster and agent list", async () => {
    const id = await newClass("A", "CA");
    await sql("insert into class_teachers (class_id, teacher_email) values ($1, 't@example.com')", [id]);
    await newStudent(id, "001", "h1");
    await sql("delete from classes where id = $1", [id]);
    expect(await count("class_teachers")).toBe(0);
    expect(await count("roster")).toBe(0);
  });

  it("deleting a user keeps the class and the roster row but drops the link to that person", async () => {
    const id = (await sql("insert into classes (name, class_code, created_by) values ('A', 'CA', 't@example.com') returning id")).rows[0].id as string;
    await sql("insert into class_teachers (class_id, teacher_email) values ($1, 't@example.com')", [id]);
    await newStudent(id, "001", "h1", "s@example.com");
    await sql("delete from users where email in ('t@example.com', 's@example.com')");
    expect((await sql("select created_by from classes where id = $1", [id])).rows[0].created_by).toBeNull();
    expect(await count("class_teachers")).toBe(0);
    const student = (await sql("select bound_email from roster where class_id = $1", [id])).rows[0];
    expect(student.bound_email).toBeNull();
  });
});
