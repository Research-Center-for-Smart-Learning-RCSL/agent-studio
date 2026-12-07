// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties audit_events, agent_versions, agents, memberships, projects and organizations, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("listing agents", () => {
  type Lib = typeof import("../src/lib/agents");
  let lib: Lib;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/agents");
  });

  beforeEach(async () => {
    await sql("truncate audit_events, agent_versions, agents, memberships, projects, organizations restart identity cascade");
    await sql("insert into organizations (id, name) values ('org-a', 'Lab A'), ('org-b', 'Lab B')");
    await sql("insert into projects (id, organization_id, name) values ('p-a1', 'org-a', 'Alpha'), ('p-a2', 'org-a', 'Beta'), ('p-b1', 'org-b', 'Gamma')");
  });

  afterAll(async () => {
    await end();
  });

  const initial = { model: "gpt-test", instructions: [{ role: "developer" as const, content: "hi" }], tools: [], settings: {} };
  // The creation time is set far from the update time, to show that the update time decides.
  const agent = (id: string, project: string, name: string, updatedAt: string, archivedAt: string | null = null) =>
    sql("insert into agents (id, project_id, name, created_at, updated_at, archived_at) values ($1, $2, $3, '2026-01-01T00:00:00Z', $4, $5)", [id, project, name, updatedAt, archivedAt]);
  const version = (id: string, n: number) =>
    sql("insert into agent_versions (agent_id, version, model, instructions, tools, settings, created_by) values ($1, $2, 'gpt-test', '[]', '[]', '{}', 'seed')", [id, n]);
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);
  const listed = async (includeArchived = false) => ids(await lib.listAgentsForProjects("all", includeArchived, "updated"));

  // Updated out of order on purpose, so neither the insert order nor the id gives the answer.
  const seed = async () => {
    await agent("agt_3", "p-b1", "Zeta", "2026-12-03T10:00:00Z");
    await agent("agt_1", "p-a1", "Mu", "2026-12-05T10:00:00Z");
    await agent("agt_4", "p-a2", "Alpha agent", "2026-12-01T10:00:00Z");
    await agent("agt_2", "p-a1", "Nu", "2026-12-04T10:00:00Z");
    for (const id of ["agt_1", "agt_2", "agt_3", "agt_4"]) await version(id, 1);
  };

  it("lists the most recently updated first, whatever organization or project it is in", async () => {
    await seed();
    expect(await listed()).toEqual(["agt_1", "agt_2", "agt_3", "agt_4"]);
  });

  it("lists by organization, project and name unless the updated order is asked for, which is the order the runtime API serves", async () => {
    await seed();
    expect(ids(await lib.listAgentsForProjects("all"))).toEqual(["agt_1", "agt_2", "agt_4", "agt_3"]);
    expect(ids(await lib.listAgentsForProjects(["p-a1", "p-a2", "p-b1"], false, "name"))).toEqual(["agt_1", "agt_2", "agt_4", "agt_3"]);
  });

  it("keeps the organization, project and name order among agents last updated at the same moment, as the ones changed together were", async () => {
    const together = "2026-11-24T12:20:28.863Z";
    await agent("pmpt_c", "p-b1", "Anna", together);
    await agent("pmpt_b", "p-a2", "Zed", together);
    await agent("pmpt_a2", "p-a1", "Mu", together);
    await agent("pmpt_a1", "p-a1", "Eta", together);
    await agent("agt_new", "p-b1", "Newest", "2026-12-06T08:00:00Z");
    expect(await listed()).toEqual(["agt_new", "pmpt_a1", "pmpt_a2", "pmpt_b", "pmpt_c"]);
  });

  it("orders agents with the same update time and the same name the same way each time", async () => {
    const at = "2026-12-02T00:00:00Z";
    await agent("agt_y", "p-a1", "Same", at);
    await agent("agt_x", "p-a1", "Same", at);
    await agent("agt_z", "p-a1", "Same", at);
    expect(await listed()).toEqual(["agt_x", "agt_y", "agt_z"]);
  });

  it("leaves out archived agents unless asked, and keeps the order when they are included", async () => {
    await seed();
    await agent("agt_old", "p-a1", "Archived", "2026-12-06T10:00:00Z", "2026-12-06T11:00:00Z");
    expect(await listed()).toEqual(["agt_1", "agt_2", "agt_3", "agt_4"]);
    expect(await listed(true)).toEqual(["agt_old", "agt_1", "agt_2", "agt_3", "agt_4"]);
  });

  it("lists only the projects asked for, most recently updated first within them", async () => {
    await seed();
    expect(ids(await lib.listAgentsForProjects(["p-a1", "p-b1"], false, "updated"))).toEqual(["agt_1", "agt_2", "agt_3"]);
    expect(await lib.listAgentsForProjects([], false, "updated")).toEqual([]);
  });

  // What the page sorts by is only worth anything if each way of changing an agent really moves it.
  describe("moving an agent to the top by changing it", () => {
    const lastToTop = async (change: (id: string) => Promise<unknown>, includeArchived = false) => {
      await seed();
      const before = await listed(includeArchived);
      const last = before[before.length - 1];
      await change(last);
      expect(await listed(includeArchived)).toEqual([last, ...before.slice(0, -1)]);
    };

    it("when a version is saved", () => lastToTop((id) => lib.saveVersion(id, initial, "editor@example.com", false)));
    it("when a version is saved and published", () => lastToTop((id) => lib.saveVersion(id, initial, "editor@example.com", true)));
    it("when a version is published", () => lastToTop((id) => lib.publishVersion(id, 1, "editor@example.com")));
    it("when it is renamed", () => lastToTop((id) => lib.updateAgentMeta(id, { name: "Renamed" }, "editor@example.com")));
    it("when its description changes", () => lastToTop((id) => lib.updateAgentMeta(id, { description: "New text" }, "editor@example.com")));
    it("when it is archived", () => lastToTop((id) => lib.setArchived(id, true, "editor@example.com"), true));

    it("when it is restored from the archive", async () => {
      await seed();
      await sql("update agents set archived_at = '2026-11-02T00:00:00Z', updated_at = '2026-11-02T00:00:00Z' where id = 'agt_4'");
      expect(await listed()).toEqual(["agt_1", "agt_2", "agt_3"]);
      await lib.setArchived("agt_4", false, "editor@example.com");
      expect(await listed()).toEqual(["agt_4", "agt_1", "agt_2", "agt_3"]);
    });

    it("when it is created, which includes a copy", async () => {
      await seed();
      const created = await lib.createAgent("p-a2", "Brand new", "editor@example.com", initial);
      expect((await listed())[0]).toBe(created);
      const copy = await lib.createAgent("p-a2", "Alpha agent", "editor@example.com", initial, { id: "agt_4", version: 1, description: "" });
      expect(await listed()).toEqual([copy, created, "agt_1", "agt_2", "agt_3", "agt_4"]);
    });

    it("but not when it is only read", async () => {
      await seed();
      const before = await listed();
      await lib.getAgent("agt_4");
      await lib.listVersions("agt_4");
      await lib.getEffectiveVersion("agt_4");
      expect(await listed()).toEqual(before);
    });
  });
});
