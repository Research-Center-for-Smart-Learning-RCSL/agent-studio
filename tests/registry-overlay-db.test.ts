// Runs only with TEST_DATABASE_URL pointing at a throwaway PostgreSQL that has the migrations applied.
// It empties audit_events, project_keys, memberships, projects and organizations, so never point it at real data.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The routes ask who is signed in; the library only needs the error class its writes throw.
let signedIn: { email: string; isAdmin: boolean; managedOrgIds: Set<string> } | null = null;
vi.mock("../src/lib/authz", () => ({
  ForbiddenError: class ForbiddenError extends Error {},
  getCurrentUser: async () => signedIn,
  canOpenAdmin: (user: { isAdmin: boolean; managedOrgIds: Set<string> }) => user.isAdmin || user.managedOrgIds.size > 0,
}));

const url = process.env.TEST_DATABASE_URL;
const stored = (key: string) => key.slice(0, -5) + "X" + key.slice(-5);

const KEY_A1 = "sk-proj-aaaaaaaaaaaaaaaa11111";
const KEY_A1_NEW = "sk-proj-aaaaaaaaaaaaaaaa77777";
const KEY_B1 = "sk-proj-cccccccccccccccc33333";
const KEY_C1 = "sk-proj-ffffffffffffffff55555";
const KEY_UNHELD = "sk-proj-hhhhhhhhhhhhhhhh99999";
const KEY_USER = "sk-abcdefghijklmnopqrstuvwx66666";
const ALL_KEYS = [KEY_A1, KEY_A1_NEW, KEY_B1, KEY_C1, KEY_UNHELD, KEY_USER];
const DEVICE = "Basic dGVzdDp0ZXN0";

describe.skipIf(!url)("Studio answering for the registry", () => {
  let lib: typeof import("../src/lib/project-keys");
  let overlay: typeof import("../src/lib/runtime-registry");
  let registryBody: typeof import("../src/lib/registry-overlay").registryBody;
  let parseRegistry: typeof import("../src/lib/rcsl-registry").parseRegistry;
  let fingerprintOf: typeof import("../src/lib/project-key-rows").fingerprintOf;
  let openaiRoute: typeof import("../src/app/api/rcsl/openai/route");
  let summaryRoute: typeof import("../src/app/api/rcsl/openai/summary/route");
  let previewRoute: typeof import("../src/app/api/admin/registry-preview/route");
  let sql: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  let end: () => Promise<void>;

  const admin = { email: "admin@example.com", isAdmin: true, managedOrgIds: new Set<string>() };
  const manager = { email: "manager@example.com", isAdmin: false, managedOrgIds: new Set(["org-a"]) };

  let openai: Record<string, { status: number; project?: string }>;
  let registry: { name: string; project: { name: string; api_key: string }[] }[];
  let registryStatusCode: number;
  let logged: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.SECRETS_KEY = Buffer.alloc(32, 7).toString("base64");
    process.env.RCSL_API = "http://rcsl.test";
    process.env.RCSL_AUTHORIZATION = DEVICE;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url });
    sql = (text, params) => pool.query(text, params);
    end = () => pool.end();
    lib = await import("../src/lib/project-keys");
    overlay = await import("../src/lib/runtime-registry");
    ({ registryBody } = await import("../src/lib/registry-overlay"));
    ({ parseRegistry } = await import("../src/lib/rcsl-registry"));
    ({ fingerprintOf } = await import("../src/lib/project-key-rows"));
    openaiRoute = await import("../src/app/api/rcsl/openai/route");
    summaryRoute = await import("../src/app/api/rcsl/openai/summary/route");
    previewRoute = await import("../src/app/api/admin/registry-preview/route");
  });

  beforeEach(async () => {
    await sql("truncate audit_events, project_keys, memberships, projects, organizations restart identity cascade");
    await sql("insert into organizations (id, name) values ('org-a', 'Studio Lab A'), ('org-b', 'Studio Lab B')");
    await sql("insert into projects (id, organization_id, name) values ('proj_a1', 'org-a', 'Studio A One'), ('proj_b1', 'org-b', 'Studio B One'), ('proj_c1', 'org-b', 'Studio C One')");
    openai = {
      [KEY_A1]: { status: 200, project: "proj_a1" },
      [KEY_A1_NEW]: { status: 200, project: "proj_a1" },
      [KEY_B1]: { status: 200, project: "proj_b1" },
      [KEY_C1]: { status: 200, project: "proj_c1" },
    };
    registry = [
      { name: "Registry Lab A", project: [{ name: "Registry A One", api_key: stored(KEY_A1) }] },
      { name: "Registry Lab B", project: [{ name: "Registry B One", api_key: stored(KEY_B1) }, { name: "Not in Studio", api_key: stored(KEY_UNHELD) }, { name: "User key", api_key: stored(KEY_USER) }] },
    ];
    registryStatusCode = 200;
    signedIn = null;
    logged = "";
    for (const stream of ["log", "info", "warn", "error"] as const) vi.spyOn(console, stream).mockImplementation((...args: unknown[]) => void (logged += args.join(" ") + "\n"));
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => ((logged += String(chunk)), true));
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("http://rcsl.test/openai")) {
        return registryStatusCode === 200 ? Response.json({ data: { organization: registry } }) : new Response("down", { status: registryStatusCode });
      }
      const key = String((init?.headers as Record<string, string>).Authorization).replace("Bearer ", "");
      const answer = openai[key] ?? { status: 401 };
      return new Response(null, { status: answer.status, headers: answer.project ? { "openai-project": answer.project } : {} });
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await end();
  });

  const hold = (key: string, projectId: string) => lib.addProjectKey({ key, target: { projectId } }, admin);
  const ctx = { params: Promise.resolve({}) };
  const ask = (route: { GET: (request: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response> }, authorization?: string) =>
    route.GET(new Request("http://studio.test/x", { headers: authorization ? { authorization } : {} }), ctx);
  const expectNoKey = (text: string) => { for (const key of ALL_KEYS) { expect(text).not.toContain(key); expect(text).not.toContain(stored(key)); } };
  const namesServed = async () => (await overlay.readRegistryOverlay()).served.map((entry) => `${entry.organization} / ${entry.project} (${entry.kind})`);

  it("serves a held key under the registry's names and every other registry key as it was listed", async () => {
    await hold(KEY_A1, "proj_a1");
    await hold(KEY_B1, "proj_b1");
    expect(await namesServed()).toEqual([
      "Registry Lab A / Registry A One (same)",
      "Registry Lab B / Registry B One (same)",
      "Registry Lab B / Not in Studio (passed)",
      "Registry Lab B / User key (passed)",
    ]);
  });

  it("serves a key added in Studio to the devices that were set to the project's old name", async () => {
    await hold(KEY_A1, "proj_a1");
    await hold(KEY_A1_NEW, "proj_a1");
    const { served } = await overlay.readRegistryOverlay();
    const one = served.find((entry) => entry.project === "Registry A One");
    expect(one).toMatchObject({ organization: "Registry Lab A", apiKey: KEY_A1_NEW, kind: "newer" });
  });

  it("stops serving a key as soon as it is revoked in Studio, though the registry still lists it", async () => {
    const { id } = await hold(KEY_A1, "proj_a1");
    expect(await namesServed()).toContain("Registry Lab A / Registry A One (same)");
    await lib.revokeProjectKey(id, admin);
    const { served, dropped } = await overlay.readRegistryOverlay();
    expect(served.map((entry) => entry.apiKey)).not.toContain(KEY_A1);
    expect(dropped).toContainEqual({ organization: "Registry Lab A", project: "Registry A One", reason: "revoked" });
  });

  it("serves a project the registry does not list under Studio's names", async () => {
    await hold(KEY_C1, "proj_c1");
    expect(await namesServed()).toContain("Studio Lab B / Studio C One (studio_only)");
  });

  it("does not serve a project an administrator switched off", async () => {
    await hold(KEY_C1, "proj_c1");
    await sql("update projects set active = false where id = 'proj_c1'");
    expect((await overlay.readRegistryOverlay()).served.map((entry) => entry.apiKey)).not.toContain(KEY_C1);
    await sql("update projects set active = true where id = 'proj_c1'");
    await sql("update organizations set active = false where id = 'org-b'");
    expect((await overlay.readRegistryOverlay()).served.map((entry) => entry.apiKey)).not.toContain(KEY_C1);
  });

  it("serves the registry's own entry when one stored key cannot be read, and the rest as usual", async () => {
    await hold(KEY_A1, "proj_a1");
    await hold(KEY_B1, "proj_b1");
    await sql("update project_keys set ciphertext = 'not a sealed secret' where fingerprint = $1", [fingerprintOf(KEY_A1)]);
    const { served } = await overlay.readRegistryOverlay();
    expect(served).toContainEqual(expect.objectContaining({ project: "Registry A One", apiKey: KEY_A1, kind: "passed" }));
    expect(served).toContainEqual(expect.objectContaining({ project: "Registry B One", apiKey: KEY_B1, kind: "same" }));
    expect(logged).toContain("registry_overlay_key_unreadable");
    expectNoKey(logged);
  });

  it("serves a key under no name but its own, whatever its stored fingerprint says", async () => {
    await hold(KEY_C1, "proj_c1");
    await sql("update project_keys set fingerprint = $1", [fingerprintOf(KEY_UNHELD)]);
    const { served } = await overlay.readRegistryOverlay();
    expect(served).toContainEqual(expect.objectContaining({ project: "Not in Studio", apiKey: KEY_UNHELD, kind: "passed" }));
    expect(served.map((entry) => entry.apiKey)).not.toContain(KEY_C1);
    expect(logged).toContain("registry_overlay_key_unreadable");
    expectNoKey(logged);
  });

  it("fails rather than serve only Studio's keys when the registry cannot be read", async () => {
    await hold(KEY_A1, "proj_a1");
    registryStatusCode = 503;
    await expect(overlay.readRegistryOverlay()).rejects.toThrow("503");
  });

  describe("GET /openai", () => {
    it("answers the credential the apps send with the registry's shape, and the devices decode every key", async () => {
      await hold(KEY_A1, "proj_a1");
      const response = await ask(openaiRoute, DEVICE);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.json();
      expect(Object.keys(body).sort()).toEqual(["data", "msg", "status"]);
      expect(body).toMatchObject({ status: true, msg: "" });
      expect(Object.keys(body.data)).toEqual(["organization"]);
      expect(parseRegistry(body).map((entry) => [entry.organization, entry.project, entry.apiKey])).toEqual([
        ["Registry Lab A", "Registry A One", KEY_A1],
        ["Registry Lab B", "Registry B One", KEY_B1],
        ["Registry Lab B", "Not in Studio", KEY_UNHELD],
        ["Registry Lab B", "User key", KEY_USER],
      ]);
    });

    it("serves the same keys, names and order as the registry for a registry Studio holds nothing of", async () => {
      const body = await (await ask(openaiRoute, DEVICE)).json();
      expect(body.data).toEqual({ organization: registry });
    });

    it("refuses a request without the credential, or with another, and says nothing of any key", async () => {
      await hold(KEY_A1, "proj_a1");
      for (const authorization of [undefined, "", "Basic", "Basic dGVzdDp0ZXN1", DEVICE + "x", DEVICE.toLowerCase(), "Bearer token"]) {
        const response = await ask(openaiRoute, authorization);
        expect(response.status, String(authorization)).toBe(401);
        expectNoKey(await response.text());
      }
    });

    it("fails closed, answering no 2xx, when the credential setting is empty", async () => {
      await hold(KEY_A1, "proj_a1");
      process.env.RCSL_AUTHORIZATION = "";
      try {
        for (const authorization of [undefined, ""]) {
          const outcome = await ask(openaiRoute, authorization).then((response) => response.status, () => "threw");
          expect(outcome).not.toBe(200);
          expect(outcome === "threw" || (outcome as number) >= 400).toBe(true);
        }
      } finally {
        process.env.RCSL_AUTHORIZATION = DEVICE;
      }
    });

    it("answers 502 without any key when the registry is down", async () => {
      await hold(KEY_A1, "proj_a1");
      registryStatusCode = 500;
      const response = await ask(openaiRoute, DEVICE);
      expect(response.status).toBe(502);
      expectNoKey(await response.text());
      expect(logged).toContain("registry_overlay_unavailable");
    });

    it("never writes a key to the log, whichever way it answers", async () => {
      await hold(KEY_A1, "proj_a1");
      await hold(KEY_A1_NEW, "proj_a1");
      await ask(openaiRoute, DEVICE);
      await ask(openaiRoute, "Basic wrong");
      registryStatusCode = 500;
      await ask(openaiRoute, DEVICE);
      expect(logged).toContain("rcsl.openai");
      expectNoKey(logged);
    });

    it("matches what the registry body builder makes of the composed list, so the route adds nothing of its own", async () => {
      await hold(KEY_A1, "proj_a1");
      const body = await (await ask(openaiRoute, DEVICE)).json();
      expect(body.data).toEqual(registryBody((await overlay.readRegistryOverlay()).served));
    });
  });

  describe("GET /openai/summary", () => {
    it("lists Studio's active organizations and projects with their OpenAI identifiers, for the credential the apps send", async () => {
      await sql("insert into organizations (id, name, active) values ('org-off', 'Switched off', false)");
      const response = await ask(summaryRoute, DEVICE);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toMatchObject({ status: true });
      expect(body.data).toEqual([
        { organization_id: "org-a", organization_title: "Studio Lab A", projects: [{ project_id: "proj_a1", project_title: "Studio A One" }] },
        { organization_id: "org-b", organization_title: "Studio Lab B", projects: [{ project_id: "proj_b1", project_title: "Studio B One" }, { project_id: "proj_c1", project_title: "Studio C One" }] },
      ]);
    });

    it("refuses another credential", async () => {
      expect((await ask(summaryRoute, undefined)).status).toBe(401);
      expect((await ask(summaryRoute, "Basic nope")).status).toBe(401);
    });
  });

  describe("the preview an administrator reads before the switch", () => {
    it("is for administrators only, not for a signed-out visitor or an organization manager", async () => {
      await hold(KEY_A1, "proj_a1");
      signedIn = null;
      expect((await previewRoute.GET()).status).toBe(401);
      signedIn = manager;
      const refused = await previewRoute.GET();
      expect(refused.status).toBe(403);
      expect(await refused.text()).not.toContain("Registry Lab");
    });

    it("lists what changes by name and count, and no key", async () => {
      const { id } = await hold(KEY_A1, "proj_a1");
      await hold(KEY_A1_NEW, "proj_a1");
      await hold(KEY_C1, "proj_c1");
      await lib.revokeProjectKey(id, admin);
      signedIn = admin;
      const response = await previewRoute.GET();
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({
        served: 5,
        passed: 3,
        same: 0,
        newer: [],
        studioOnly: ["Studio Lab A / Studio A One", "Studio Lab B / Studio C One"],
        dropped: [{ name: "Registry Lab A / Registry A One", reason: "revoked" }],
      });
      expectNoKey(text);
    });

    it("answers 502 when the registry cannot be read", async () => {
      signedIn = admin;
      registryStatusCode = 500;
      expect((await previewRoute.GET()).status).toBe(502);
    });
  });
});
