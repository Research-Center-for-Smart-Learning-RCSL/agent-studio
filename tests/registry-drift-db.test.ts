// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties audit_events, registry_findings, project_keys, memberships, projects and organizations, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

let signedIn: { email: string; isAdmin: boolean; managedOrgIds: Set<string> } | null = null;
vi.mock("../src/lib/authz", () => ({
  ForbiddenError: class ForbiddenError extends Error {},
  getCurrentUser: async () => signedIn,
  canOpenAdmin: (user: { isAdmin: boolean; managedOrgIds: Set<string> }) => user.isAdmin || user.managedOrgIds.size > 0,
}));

const url = process.env.TEST_DATABASE_URL;
const stored = (key: string) => key.slice(0, -5) + "X" + key.slice(-5);

const KEY_A1 = "sk-proj-aaaaaaaaaaaaaaaa11111";
const KEY_LATE = "sk-proj-llllllllllllllll22222";
const KEY_TEAM = "sk-proj-tttttttttttttttt33333";
const KEY_USER = "sk-abcdefghijklmnopqrstuvwx44444";
const KEY_B1 = "sk-proj-bbbbbbbbbbbbbbbb55555";
const KEY_LATER = "sk-proj-rrrrrrrrrrrrrrrr66666";
const ALL_KEYS = [KEY_A1, KEY_LATE, KEY_TEAM, KEY_USER, KEY_B1, KEY_LATER];

describe.skipIf(!url)("registry keys Studio has never held", () => {
  let lib: typeof import("../src/lib/project-keys");
  let drift: typeof import("../src/lib/registry-drift-store");
  let route: typeof import("../src/app/api/admin/registry-drift/route");
  let ForbiddenError: typeof import("../src/lib/authz").ForbiddenError;
  let fingerprintOf: typeof import("../src/lib/project-key-rows").fingerprintOf;
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const admin = { email: "admin@example.com", isAdmin: true, managedOrgIds: new Set<string>() };
  const manager = { email: "manager@example.com", isAdmin: false, managedOrgIds: new Set(["org-a"]) };
  const nobody = { email: "nobody@example.com", isAdmin: false, managedOrgIds: new Set<string>() };

  let openai: Record<string, { status: number; project?: string }>;
  let registry: { name: string; project: { name: string; api_key: string }[] }[];
  let registryStatusCode: number;
  let fetched: number;
  let asked: number;
  let logged: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.RCSL_API = "http://rcsl.test";
    process.env.RCSL_AUTHORIZATION = "Basic dGVzdDp0ZXN0";
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/project-keys");
    drift = await import("../src/lib/registry-drift-store");
    route = await import("../src/app/api/admin/registry-drift/route");
    ({ ForbiddenError } = await import("../src/lib/authz"));
    ({ fingerprintOf } = await import("../src/lib/project-key-rows"));
  });

  beforeEach(async () => {
    await sql("truncate audit_events, registry_findings, project_keys, memberships, projects, organizations restart identity cascade");
    await sql("insert into organizations (id, name) values ('org-a', 'Studio Lab A'), ('org-b', 'Studio Lab B')");
    await sql("update organizations set active = false where id = 'org-b'");
    await sql("insert into projects (id, organization_id, name) values ('proj_a1', 'org-a', 'A One'), ('proj_b1', 'org-b', 'B One')");
    openai = { [KEY_A1]: { status: 200, project: "proj_a1" }, [KEY_B1]: { status: 200, project: "proj_b1" } };
    // The registry lists a key Studio holds, a project key of a team Studio has, one of a team it does not, and a user key.
    registry = [
      { name: "Studio Lab A", project: [{ name: "A One", api_key: stored(KEY_A1) }, { name: "Late addition", api_key: stored(KEY_LATE) }] },
      { name: "Brand New Team", project: [{ name: "Team project", api_key: stored(KEY_TEAM) }] },
      { name: "Studio Lab B", project: [{ name: "User key", api_key: stored(KEY_USER) }] },
    ];
    registryStatusCode = 200;
    signedIn = null;
    fetched = 0;
    asked = 0;
    logged = "";
    for (const stream of ["log", "info", "warn", "error"] as const) vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => void (logged += args.join(" ") + "\n"));
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => ((logged += String(chunk)), true));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("http://rcsl.test/openai")) {
        fetched++;
        return registryStatusCode === 200 ? Response.json({ data: { organization: registry } }) : new Response("down", { status: registryStatusCode });
      }
      asked++;
      const key = String((init?.headers as Record<string, string>).Authorization).replace("Bearer ", "");
      const answer = openai[key] ?? { status: 401 };
      return new Response(null, { status: answer.status, headers: answer.project ? { "openai-project": answer.project } : {} });
    });
    await lib.addProjectKey({ key: KEY_A1, target: { projectId: "proj_a1" } }, admin);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await end();
  });

  const expectNoKey = (text: string) => {
    for (const key of ALL_KEYS) {
      expect(text).not.toContain(key);
      expect(text).not.toContain(stored(key));
      expect(text).not.toContain(fingerprintOf(key));
    }
  };
  const label = (item: { organization: string; project: string; kind: string; lastFour: string }) => `${item.organization} / ${item.project} / ${item.kind} / ${item.lastFour}`;
  const pending = async () => (await drift.readRegistryDrift(admin)).pending;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  it("lists the keys Studio holds no copy of, by what it can do with each, and not the one it holds", async () => {
    const found = await drift.readRegistryDrift(admin);
    expect(found.known).toEqual([]);
    expect(found.pending.map(label).sort()).toEqual([
      "Brand New Team / Team project / unchecked / 3333",
      "Studio Lab A / Late addition / unchecked / 2222",
      "Studio Lab B / User key / not_project_key / 4444",
    ]);
    for (const item of found.pending) {
      expect(item.id).toMatch(/^[0-9a-f]{16}$/);
      expect(item.fingerprint).toHaveLength(8);
      expect(item.acknowledgedAt).toBeNull();
    }
    expectNoKey(JSON.stringify(found) + logged);
  });

  it("does not report a key Studio revoked, a key of an inactive project, or one it has since taken in", async () => {
    await lib.addProjectKey({ key: KEY_B1, target: { projectId: "proj_b1" } }, admin);
    registry[2].project.push({ name: "B One", api_key: stored(KEY_B1) });
    expect((await pending()).map((item) => item.lastFour).sort()).toEqual(["2222", "3333", "4444"]);

    openai[KEY_LATE] = { status: 200, project: "proj_a1" };
    await lib.addProjectKey({ key: KEY_LATE, target: { projectId: "proj_a1" } }, admin);
    expect((await pending()).map((item) => item.lastFour).sort()).toEqual(["3333", "4444"]);

    const [row] = (await sql("select id from project_keys where last_four = '2222'")).rows;
    await lib.revokeProjectKey(row.id as number, admin);
    expect((await pending()).map((item) => item.lastFour).sort()).toEqual(["3333", "4444"]);
  });

  it("lists a key once however many labels the registry lists it under", async () => {
    registry[1].project.push({ name: "Same key, other label", api_key: stored(KEY_TEAM) });
    expect((await pending()).filter((item) => item.lastFour === "3333")).toHaveLength(1);
  });

  it("keeps the time a key was first met, puts the newest first, and shows one that appears later", async () => {
    const first = await pending();
    const met = Object.fromEntries(first.map((item) => [item.id, item.firstSeenAt]));
    await wait(25);
    registry[0].project.push({ name: "Newest", api_key: stored(KEY_LATER) });
    const second = await pending();
    expect(second).toHaveLength(4);
    expect(second[0].lastFour).toBe("6666");
    for (const item of second.slice(1)) expect(item.firstSeenAt).toBe(met[item.id]);
    expect(new Date(second[0].firstSeenAt).getTime()).toBeGreaterThan(new Date(met[second[1].id]).getTime());
  });

  describe("marking keys as known", () => {
    it("moves the keys from the ones to deal with to the known ones, audits it, and keeps who did it", async () => {
      const [target] = (await pending()).filter((item) => item.lastFour === "4444");
      expect(await drift.acknowledgeRegistryDrift({ ids: [target.id], acknowledged: true }, admin)).toEqual({ changed: 1 });
      const found = await drift.readRegistryDrift(admin);
      expect(found.pending.map((item) => item.lastFour).sort()).toEqual(["2222", "3333"]);
      expect(found.known).toEqual([expect.objectContaining({ lastFour: "4444", acknowledgedBy: "admin@example.com", acknowledgedAt: expect.any(String) })]);
      const audits = (await sql("select actor, action, target_type, target_id, detail from audit_events where action like 'registry_drift.%'")).rows;
      expect(audits).toEqual([
        { actor: "admin@example.com", action: "registry_drift.acknowledge", target_type: "registry", target_id: "drift", detail: { count: 1, keys: [{ organization: "Studio Lab B", project: "User key", lastFour: "4444", fingerprint: target.fingerprint }] } },
      ]);
      expectNoKey(JSON.stringify(audits) + JSON.stringify(found) + logged);
    });

    it("takes the mark off again, and audits that too", async () => {
      await drift.acknowledgeRegistryDrift({ ids: "all", acknowledged: true }, admin);
      expect((await drift.readRegistryDrift(admin)).pending).toEqual([]);
      const [target] = (await drift.readRegistryDrift(admin)).known.filter((item) => item.lastFour === "3333");
      expect(await drift.acknowledgeRegistryDrift({ ids: [target.id], acknowledged: false }, admin)).toEqual({ changed: 1 });
      const found = await drift.readRegistryDrift(admin);
      expect(found.pending.map((item) => item.lastFour)).toEqual(["3333"]);
      expect(found.pending[0].acknowledgedBy).toBeNull();
      expect(found.known).toHaveLength(2);
      expect((await sql("select action from audit_events where action like 'registry_drift.%' order by id")).rows.map((row) => row.action)).toEqual(["registry_drift.acknowledge", "registry_drift.restore"]);
    });

    it("marks every key to deal with at once, and a key that turns up later still has to be dealt with", async () => {
      expect(await drift.acknowledgeRegistryDrift({ ids: "all", acknowledged: true }, admin)).toEqual({ changed: 3 });
      expect(await drift.acknowledgeRegistryDrift({ ids: "all", acknowledged: true }, admin)).toEqual({ changed: 0 });
      registry[0].project.push({ name: "Newest", api_key: stored(KEY_LATER) });
      const found = await drift.readRegistryDrift(admin);
      expect(found.pending.map((item) => item.lastFour)).toEqual(["6666"]);
      expect(found.known).toHaveLength(3);
    });

    it("ignores an id that is not among the registry's keys, so nothing can be marked in advance", async () => {
      expect(await drift.acknowledgeRegistryDrift({ ids: ["0123456789abcdef"], acknowledged: true }, admin)).toEqual({ changed: 0 });
      expect((await sql("select count(*)::int as n from registry_findings where acknowledged_at is not null")).rows[0].n).toBe(0);
      expect((await sql("select count(*)::int as n from audit_events where action like 'registry_drift.%'")).rows[0].n).toBe(0);
      expect((await drift.readRegistryDrift(admin)).pending).toHaveLength(3);
    });

    it("leaves a key marked as known when the registry stops listing it and lists it again", async () => {
      await drift.acknowledgeRegistryDrift({ ids: "all", acknowledged: true }, admin);
      const listed = registry;
      registry = [];
      expect(await drift.readRegistryDrift(admin)).toEqual({ pending: [], known: [] });
      registry = listed;
      const found = await drift.readRegistryDrift(admin);
      expect(found.pending).toEqual([]);
      expect(found.known).toHaveLength(3);
    });
  });

  describe("who may look and who may mark", () => {
    it("is for administrators only, and asks the registry nothing for anyone else", async () => {
      for (const actor of [manager, nobody]) {
        await expect(drift.readRegistryDrift(actor)).rejects.toBeInstanceOf(ForbiddenError);
        await expect(drift.acknowledgeRegistryDrift({ ids: "all", acknowledged: true }, actor)).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect(fetched).toBe(0);
      expect((await sql("select count(*)::int as n from registry_findings")).rows[0].n).toBe(0);
      expect((await sql("select count(*)::int as n from audit_events where action like 'registry_drift.%'")).rows[0].n).toBe(0);
    });

    it("answers the route with 401 when nobody is signed in and 403 for a manager, and gives an administrator the list without keys", async () => {
      expect((await route.GET()).status).toBe(401);
      signedIn = manager;
      expect((await route.GET()).status).toBe(403);
      signedIn = nobody;
      expect((await route.GET()).status).toBe(403);
      signedIn = admin;
      const response = await route.GET();
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const body = await response.text();
      expect(JSON.parse(body).pending).toHaveLength(3);
      expectNoKey(body + logged);
    });
  });

  describe("what an import learns about them", () => {
    const kinds = async () => Object.fromEntries((await pending()).map((item) => [item.project, item.kind]));
    const notes = async () => Object.fromEntries((await sql("select check_result, count(*)::int as n from registry_findings group by check_result")).rows.map((row) => [String(row.check_result), row.n]));

    beforeEach(() => {
      // A key OpenAI no longer accepts is refused (the stand-in answers 401 for any key it was not told of), and one it confirms for a project Studio lacks is not filed.
      openai[KEY_TEAM] = { status: 200, project: "proj_team" };
    });

    it("says nothing of a project key until an import has asked, and a page never asks OpenAI itself", async () => {
      expect(await kinds()).toEqual({ "Late addition": "unchecked", "Team project": "unchecked", "User key": "not_project_key" });
      expect(asked).toBe(1);
      await pending();
      expect(asked).toBe(1);
    });

    it("records a key OpenAI did not confirm and one it confirmed for a project Studio lacks, and lists them so", async () => {
      await pending();
      const report = await lib.importRegistryKeys(admin);
      expect(report.imported).toBe(0);
      expect(report.problems.map((problem) => `${problem.project}:${problem.reason}`).sort()).toEqual(["Late addition:refused", "Team project:unknown_project", "User key:not_project_key"]);
      expect(await kinds()).toEqual({ "Late addition": "refused", "Team project": "unknown_project", "User key": "not_project_key" });
      // The user key was met but never asked about, so its note stays empty.
      expect(await notes()).toEqual({ refused: 1, unknown_project: 1, null: 1 });
      expect((await sql("select count(*)::int as n from registry_findings where check_result is not null and checked_at is null")).rows[0].n).toBe(0);
    });

    it("overwrites the note at the next import, and a key that is then filed leaves the list", async () => {
      await lib.importRegistryKeys(admin);
      expect((await kinds())["Late addition"]).toBe("refused");
      openai[KEY_LATE] = { status: 200, project: "proj_a1" };
      openai[KEY_TEAM] = { status: 401 };
      const report = await lib.importRegistryKeys(admin);
      expect(report.imported).toBe(1);
      expect(await kinds()).toEqual({ "Team project": "refused", "User key": "not_project_key" });
    });

    it("keeps what an administrator acknowledged, and the time the key was first met, across an import", async () => {
      const [before] = (await pending()).filter((item) => item.project === "Late addition");
      await drift.acknowledgeRegistryDrift({ ids: [before.id], acknowledged: true }, admin);
      await lib.importRegistryKeys(admin);
      const found = await drift.readRegistryDrift(admin);
      expect(found.known).toEqual([expect.objectContaining({ project: "Late addition", kind: "refused", acknowledgedBy: "admin@example.com", firstSeenAt: before.firstSeenAt })]);
      expect(found.pending.map((item) => item.project).sort()).toEqual(["Team project", "User key"]);
    });

    it("does not undo or hide an import when the note cannot be written", async () => {
      openai[KEY_LATE] = { status: 200, project: "proj_a1" };
      await sql("create function drift_note_fails() returns trigger language plpgsql as $$ begin raise exception 'cannot write'; end $$");
      await sql("create trigger drift_note_fails before insert or update on registry_findings for each row execute function drift_note_fails()");
      try {
        const report = await lib.importRegistryKeys(admin);
        expect(report.imported).toBe(1);
        expect(logged).toContain("registry_checks_not_recorded");
      } finally {
        await sql("drop trigger drift_note_fails on registry_findings");
        await sql("drop function drift_note_fails()");
      }
      expect((await sql("select count(*)::int as n from project_keys where last_four = '2222' and revoked_at is null")).rows[0].n).toBe(1);
    });

    it("keeps nothing but the fingerprint and the note of a key", async () => {
      await lib.importRegistryKeys(admin);
      const rows = (await sql("select * from registry_findings")).rows;
      expect(Object.keys(rows[0]).sort()).toEqual(["acknowledged_at", "acknowledged_by", "check_result", "checked_at", "fingerprint", "first_seen_at"]);
      // The fingerprint is what the table is keyed by; the key itself, as typed or as the registry stores it, is nowhere.
      for (const key of ALL_KEYS) {
        expect(JSON.stringify(rows) + logged).not.toContain(key);
        expect(JSON.stringify(rows) + logged).not.toContain(stored(key));
      }
    });
  });

  it("fails without recording anything when the registry cannot be read, and the route says so", async () => {
    registryStatusCode = 503;
    await expect(drift.readRegistryDrift(admin)).rejects.toThrow();
    await expect(drift.acknowledgeRegistryDrift({ ids: "all", acknowledged: true }, admin)).rejects.toThrow();
    signedIn = admin;
    expect((await route.GET()).status).toBe(502);
    expect((await sql("select count(*)::int as n from registry_findings")).rows[0].n).toBe(0);
    expectNoKey(logged);
  });
});
