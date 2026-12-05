import { describe, expect, it, vi } from "vitest";
import { candidates, fetchRegistry, isProjectKey, keyFromRegistry, keysOfProject, missingOrganizations, nameKey, parseRegistry, projectIdOfKey } from "../src/lib/rcsl-registry";

// The registry keeps each key with one extra character inserted before its last five.
const stored = (key: string) => key.slice(0, -5) + "X" + key.slice(-5);

const payload = {
  data: {
    organization: [
      {
        name: "AUECE_Asia_University_Early_Childhood_Education",
        project: [
          { name: "115-1 AI教學代理人結合機器人教學應用工作坊", api_key: stored("sk-proj-aaaaaaaaaaaaaaaa12345") },
          { name: "114學習科學A", api_key: stored("sk-proj-bbbbbbbbbbbbbbbb12345") },
        ],
      },
      { name: "Js English", project: [{ name: "Js English", api_key: stored("sk-proj-cccccccccccccccc12345") }] },
    ],
  },
};

describe("keyFromRegistry", () => {
  it("removes the character the registry inserts before the last five", () => {
    expect(keyFromRegistry(stored("sk-proj-abcdefgh12345"))).toBe("sk-proj-abcdefgh12345");
  });

  it("rejects anything that is not a usable OpenAI key", () => {
    expect(keyFromRegistry("pk-proj-abcdefghijkl")).toBeNull();
    expect(keyFromRegistry("sk-short")).toBeNull();
    expect(keyFromRegistry("")).toBeNull();
    expect(keyFromRegistry(undefined)).toBeNull();
    expect(keyFromRegistry(12345)).toBeNull();
  });
});

describe("parseRegistry", () => {
  it("lists every project with its decoded key", () => {
    expect(parseRegistry(payload)).toEqual([
      { organization: "AUECE_Asia_University_Early_Childhood_Education", project: "115-1 AI教學代理人結合機器人教學應用工作坊", apiKey: "sk-proj-aaaaaaaaaaaaaaaa12345" },
      { organization: "AUECE_Asia_University_Early_Childhood_Education", project: "114學習科學A", apiKey: "sk-proj-bbbbbbbbbbbbbbbb12345" },
      { organization: "Js English", project: "Js English", apiKey: "sk-proj-cccccccccccccccc12345" },
    ]);
  });

  it("skips what it cannot read instead of failing the whole registry", () => {
    const messy = {
      data: {
        organization: [
          null,
          { name: "No projects" },
          { name: "Bad projects", project: "nope" },
          { name: "Mixed", project: [null, { name: "No key" }, { name: "Not a key", api_key: "hello" }, { name: "Good", api_key: stored("sk-proj-dddddddddddddddd12345") }] },
        ],
      },
    };
    expect(parseRegistry(messy)).toEqual([{ organization: "Mixed", project: "Good", apiKey: "sk-proj-dddddddddddddddd12345" }]);
  });

  it("returns nothing for a payload of the wrong shape", () => {
    for (const bad of [null, undefined, {}, { data: {} }, { data: { organization: "x" } }, "text", 3]) expect(parseRegistry(bad)).toEqual([]);
  });

  it("keeps a keyed project whose name is missing, so a key can still be matched", () => {
    expect(parseRegistry({ data: { organization: [{ project: [{ api_key: stored("sk-proj-eeeeeeeeeeeeeeee12345") }] }] } })).toEqual([
      { organization: "", project: "", apiKey: "sk-proj-eeeeeeeeeeeeeeee12345" },
    ]);
  });
});

describe("fetchRegistry", () => {
  it("asks the registry with its authorization and parses the answer", async () => {
    const fetchImpl = vi.fn(async () => Response.json(payload));
    const found = await fetchRegistry("http://rcsl:8887", "Basic abc", fetchImpl as unknown as typeof fetch);
    expect(found).toHaveLength(3);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://rcsl:8887/openai");
    expect(init.headers).toEqual({ Authorization: "Basic abc" });
  });

  it("fails when the registry does", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 502 }));
    await expect(fetchRegistry("http://rcsl:8887", "x", fetchImpl as unknown as typeof fetch)).rejects.toThrow("502");
  });
});

describe("projectIdOfKey", () => {
  const reply = (status: number, project?: string) => new Response(null, { status, headers: project ? { "openai-project": project } : {} });

  it("reads the project from the header of an accepted request, sending the key only to OpenAI", async () => {
    const fetchImpl = vi.fn(async () => reply(200, "proj_abc123"));
    expect(await projectIdOfKey("sk-proj-key", fetchImpl as unknown as typeof fetch)).toBe("proj_abc123");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).origin).toBe("https://api.openai.com");
    expect(init.headers).toEqual({ Authorization: "Bearer sk-proj-key" });
  });

  it("tries the next endpoint when the key may not use the first", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(reply(403))
      .mockResolvedValueOnce(reply(200, "proj_second"));
    expect(await projectIdOfKey("sk-proj-key", fetchImpl as unknown as typeof fetch)).toBe("proj_second");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("gives no project for a rejected key", async () => {
    const fetchImpl = vi.fn(async () => reply(401));
    expect(await projectIdOfKey("sk-proj-key", fetchImpl as unknown as typeof fetch)).toBeNull();
  });

  it("does not trust a header that is not a project id, or one on a failed request", async () => {
    expect(await projectIdOfKey("k", (async () => reply(200, "org-xyz")) as unknown as typeof fetch)).toBeNull();
    expect(await projectIdOfKey("k", (async () => reply(200)) as unknown as typeof fetch)).toBeNull();
    expect(await projectIdOfKey("k", (async () => reply(429, "proj_abc")) as unknown as typeof fetch)).toBeNull();
  });

  it("survives a network failure", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("fetch failed"); });
    expect(await projectIdOfKey("k", fetchImpl as unknown as typeof fetch)).toBeNull();
  });
});

describe("keysOfProject", () => {
  it("finds the keys of one project by exact organization and name, once each", () => {
    const registry = [
      { organization: "A", project: "P", apiKey: "sk-1" },
      { organization: "A", project: "P", apiKey: "sk-1" },
      { organization: "A", project: "P", apiKey: "sk-2" },
      { organization: "A", project: "Q", apiKey: "sk-3" },
      { organization: "B", project: "P", apiKey: "sk-4" },
    ];
    expect(keysOfProject(registry, "A", "P")).toEqual(["sk-1", "sk-2"]);
    expect(keysOfProject(registry, "A", "missing")).toEqual([]);
  });
});

describe("nameKey", () => {
  it("ignores case, spacing, punctuation and full-width forms", () => {
    expect(nameKey("114 學習科學A")).toBe(nameKey("114學習科學a"));
    expect(nameKey("AUECE-Asia_University")).toBe(nameKey("auece asia university"));
    expect(nameKey("ＡＢＣ１２３")).toBe("abc123");
  });

  it("still tells different names apart", () => {
    expect(nameKey("114學習科學A")).not.toBe(nameKey("114學習科學B"));
  });
});

describe("isProjectKey", () => {
  it("accepts project and service account keys only", () => {
    expect(isProjectKey("sk-proj-abc")).toBe(true);
    expect(isProjectKey("sk-svcacct-abc")).toBe(true);
    // A user-level key names the user's default project, not the project the registry lists it under.
    expect(isProjectKey("sk-abcdefghijklmnop")).toBe(false);
    expect(isProjectKey("sk-chinese-abcdef")).toBe(false);
    expect(isProjectKey("sk-admin-abcdef")).toBe(false);
  });
});

describe("candidates", () => {
  const registry = parseRegistry(payload);
  const organizations = [{ id: "org-auece", name: "AUECE-Asia_University_Early_Childhood_Education" }, { id: "org-other", name: "Other" }];
  const active = (organizationId: string, name: string) => ({ organizationId, name, active: true });

  it("offers what Studio does not have and suggests the organization of the same name", () => {
    expect(candidates(registry, organizations, [active("org-auece", "114 學習科學A")])).toEqual([
      { organization: "AUECE_Asia_University_Early_Childhood_Education", project: "115-1 AI教學代理人結合機器人教學應用工作坊", suggestedOrganizationId: "org-auece" },
      { organization: "Js English", project: "Js English", suggestedOrganizationId: null },
    ]);
  });

  it("does not treat a project of the same name in another organization as present", () => {
    expect(candidates(registry, organizations, [active("org-other", "114學習科學A")]).map((c) => c.project)).toContain("114學習科學A");
  });

  it("offers an inactive project again, so adding it can bring it back", () => {
    const inactive = [{ organizationId: "org-auece", name: "114學習科學A", active: false }];
    expect(candidates(registry, organizations, inactive).map((c) => c.project)).toContain("114學習科學A");
  });

  it("lists a project once however many keys the registry holds for it", () => {
    const twice = [...registry, { ...registry[0], apiKey: "sk-another" }];
    expect(candidates(twice, organizations, []).filter((c) => c.project === registry[0].project)).toHaveLength(1);
  });

  it("leaves out entries with no name", () => {
    expect(candidates([{ organization: "", project: "", apiKey: "sk-x" }], organizations, [])).toEqual([]);
  });

  it("makes no suggestion when two Studio organizations carry the same name", () => {
    const twins = [{ id: "org-1", name: "Lab X" }, { id: "org-2", name: "Lab-X" }];
    expect(candidates([{ organization: "lab x", project: "P", apiKey: "sk-1" }], twins, [])[0].suggestedOrganizationId).toBeNull();
  });

  it("does not match organizations or projects whose names are only punctuation", () => {
    const blank = [{ id: "org-1", name: "???" }];
    const found = candidates([{ organization: "!!!", project: "..", apiKey: "sk-1" }], blank, [active("org-1", "--")]);
    expect(found).toEqual([{ organization: "!!!", project: "..", suggestedOrganizationId: null }]);
  });

  it("sorts by organization, then project", () => {
    const entries = [
      { organization: "B", project: "2", apiKey: "k" },
      { organization: "A", project: "9", apiKey: "k" },
      { organization: "B", project: "1", apiKey: "k" },
      { organization: "A", project: "1", apiKey: "k" },
    ];
    expect(candidates(entries, [], []).map((c) => `${c.organization}${c.project}`)).toEqual(["A1", "A9", "B1", "B2"]);
  });
});

describe("missingOrganizations", () => {
  it("names the registry organizations Studio lacks, once each and in order", () => {
    const registry = [
      { organization: "Zed Lab", project: "a", apiKey: "k" },
      { organization: "Zed Lab", project: "b", apiKey: "k" },
      { organization: "AUECE-Asia", project: "a", apiKey: "k" },
      { organization: "Known Lab", project: "a", apiKey: "k" },
      { organization: "", project: "a", apiKey: "k" },
    ];
    expect(missingOrganizations(registry, [{ name: "known_lab" }])).toEqual(["AUECE-Asia", "Zed Lab"]);
  });
});
