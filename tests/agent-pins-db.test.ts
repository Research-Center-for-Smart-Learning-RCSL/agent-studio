// Runs against a throwaway PostgreSQL with migrations applied, as this test truncates its own fixture tables.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

let signedInAs: string;
vi.mock("../src/auth", () => ({ auth: async () => ({ user: { email: signedInAs } }) }));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("personal agent pins", () => {
  let pool: Pool;
  let setAgentPinned: typeof import("../src/app/(app)/agent-pin-action").setAgentPinnedAction;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: url });
    setAgentPinned = (await import("../src/app/(app)/agent-pin-action")).setAgentPinnedAction;
  });

  beforeEach(async () => {
    await pool.query(`
      truncate users, organizations restart identity cascade;
      insert into users (email) values ('alice@example.com'), ('bob@example.com');
      insert into organizations (id, name) values ('org-test', 'Test');
      insert into projects (id, organization_id, name) values
        ('public-project', 'org-test', 'Shared'), ('private-project', 'org-test', 'Restricted');
      insert into agents (id, project_id, name) values
        ('pmpt_shared', 'public-project', 'Shared agent'), ('agt_private', 'private-project', 'Restricted agent');
      insert into memberships (user_email, project_id, role) values
        ('alice@example.com', 'public-project', 'viewer'), ('bob@example.com', 'public-project', 'viewer');
    `);
    signedInAs = "alice@example.com";
  });

  afterAll(async () => {
    await pool?.end();
  });

  const pins = async () => (await pool.query("select user_email, agent_id from agent_pins order by user_email")).rows;

  it("lets viewers pin and unpin independently, including repeated requests", async () => {
    expect(await setAgentPinned("pmpt_shared", true)).toMatchObject({ ok: true });
    expect(await setAgentPinned("pmpt_shared", true)).toMatchObject({ ok: true });
    signedInAs = "bob@example.com";
    expect(await setAgentPinned("pmpt_shared", true)).toMatchObject({ ok: true });
    expect(await pins()).toEqual([
      { user_email: "alice@example.com", agent_id: "pmpt_shared" },
      { user_email: "bob@example.com", agent_id: "pmpt_shared" },
    ]);
    expect(await setAgentPinned("pmpt_shared", false)).toMatchObject({ ok: true });
    expect(await setAgentPinned("pmpt_shared", false)).toMatchObject({ ok: true });
    expect(await pins()).toEqual([{ user_email: "alice@example.com", agent_id: "pmpt_shared" }]);
  });

  it("rejects agents outside the account's current project access", async () => {
    expect(await setAgentPinned("agt_private", true)).toMatchObject({ ok: false, error: "沒有權限" });
    expect(await setAgentPinned("agt_missing", true)).toMatchObject({ ok: false, error: "沒有權限" });
    expect(await pins()).toEqual([]);
  });
});
