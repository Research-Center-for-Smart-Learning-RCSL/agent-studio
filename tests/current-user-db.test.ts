// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties memberships, users, projects and organizations, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let signedInAs: string | null = null;
vi.mock("../src/auth", () => ({ auth: async () => (signedInAs ? { user: { email: signedInAs } } : null) }));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("the signed-in user's membership", () => {
  let current: () => Promise<import("../src/lib/authz").CurrentUser | null>;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    current = (await import("../src/lib/authz")).getCurrentUser;
  });

  beforeEach(async () => {
    await sql("truncate memberships, users, projects, organizations restart identity cascade");
    await sql("insert into organizations (id, name) values ('org-a', 'Lab A'), ('org-empty', 'Lab Without Projects')");
    await sql("insert into projects (id, organization_id, name) values ('proj_a1', 'org-a', 'A One')");
    await sql(
      "insert into users (email, is_admin) values ('bare@example.com', false), ('project@example.com', false), ('org@example.com', false), ('empty-org@example.com', false), ('admin@example.com', true)",
    );
    await sql(
      "insert into memberships (user_email, project_id, role) values ('project@example.com', 'proj_a1', 'viewer')",
    );
    await sql(
      "insert into memberships (user_email, organization_id, role) values ('org@example.com', 'org-a', 'editor'), ('empty-org@example.com', 'org-empty', 'viewer')",
    );
  });

  afterAll(async () => {
    await end();
  });

  const as = async (email: string | null) => {
    signedInAs = email;
    return current();
  };

  it("is not a member for an account nobody has added to an organization or a project", async () => {
    expect(await as("bare@example.com")).toMatchObject({ isMember: false, isAdmin: false });
  });

  it("is a member once added to a single project, or to an organization", async () => {
    expect(await as("project@example.com")).toMatchObject({ isMember: true });
    expect(await as("org@example.com")).toMatchObject({ isMember: true });
  });

  it("counts someone added to an organization that has no project yet, who has no project role", async () => {
    const user = await as("empty-org@example.com");
    expect(user).toMatchObject({ isMember: true });
    expect([...user!.projectRoles.keys()]).toEqual([]);
  });

  it("does not make an administrator a member, because the page lets administrators in on their own", async () => {
    expect(await as("admin@example.com")).toMatchObject({ isAdmin: true, isMember: false });
  });

  it("is nobody when no one is signed in or the account is unknown", async () => {
    expect(await as(null)).toBeNull();
    expect(await as("stranger@example.com")).toBeNull();
  });
});
