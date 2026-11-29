import { describe, expect, it } from "vitest";
import {
  encodeScope, forwardablePath, logsCaller, nameKey, needsAdmin, parseLogsAgents, projectAliases,
  type LogsAgentRef, type ScopeProject,
} from "../src/lib/logs-scope";

const projects: ScopeProject[] = [
  { id: "p1", name: "餐廳", organizationId: "o1", organizationName: "RCSL" },
  { id: "p2", name: "櫃台", organizationId: "o1", organizationName: "RCSL" },
  { id: "p3", name: "Lab", organizationId: "o2", organizationName: "Other" },
];

const base = { projects, path: "v1/turns" };

describe("logsCaller", () => {
  it("lets an administrator with no filter read everything", () => {
    expect(logsCaller({ ...base, isAdmin: true, readable: null, filter: {} })).toEqual({ kind: "admin" });
  });

  it("narrows an administrator to the selected project", () => {
    expect(logsCaller({ ...base, isAdmin: true, readable: null, filter: { organization: "o1", project: "p2" } }))
      .toEqual({ kind: "scoped", pairs: [["RCSL", "櫃台"]] });
    expect(logsCaller({ ...base, isAdmin: true, readable: null, filter: { organization: "o2" } }))
      .toEqual({ kind: "scoped", pairs: [["Other", "Lab"]] });
  });

  it("keeps an administrator unrestricted on views that add up every project", () => {
    for (const path of ["v1/analytics/summary", "v1/admin/users"]) {
      expect(logsCaller({ ...base, path, isAdmin: true, readable: null, filter: { organization: "o1" } }))
        .toEqual({ kind: "admin" });
    }
  });

  it("limits a member to the projects they can read", () => {
    expect(logsCaller({ ...base, isAdmin: false, readable: new Set(["p1", "p3"]), filter: {} }))
      .toEqual({ kind: "scoped", pairs: [["RCSL", "餐廳"], ["Other", "Lab"]] });
  });

  it("never widens a member through the filter", () => {
    expect(logsCaller({ ...base, isAdmin: false, readable: new Set(["p1"]), filter: { project: "p2" } }))
      .toEqual({ kind: "scoped", pairs: [] });
    expect(logsCaller({ ...base, isAdmin: false, readable: new Set(["p1"]), filter: { organization: "o2" } }))
      .toEqual({ kind: "scoped", pairs: [] });
  });

  it("gives a member who may read nothing an empty scope, and never admin", () => {
    expect(logsCaller({ ...base, isAdmin: false, readable: new Set(), filter: {} })).toEqual({ kind: "scoped", pairs: [] });
    expect(logsCaller({ ...base, path: "v1/analytics/summary", isAdmin: false, readable: new Set(["p1"]), filter: {} }).kind)
      .toBe("scoped");
  });

  it("lists a project name shared by two ids once", () => {
    const dup = [...projects, { id: "p4", name: "餐廳", organizationId: "o1", organizationName: "RCSL" }];
    const caller = logsCaller({ projects: dup, path: "v1/turns", isAdmin: false, readable: new Set(["p1", "p4"]), filter: {} });
    expect(caller).toEqual({ kind: "scoped", pairs: [["RCSL", "餐廳"]] });
  });
});

describe("scope header", () => {
  it("round-trips non-ASCII names as base64url JSON", () => {
    const pairs: [string, string][] = [["Nian-Shing Chen's Research Group", "AI_Based 研究"]];
    const header = encodeScope(pairs);
    expect(header).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))).toEqual(pairs);
  });
});

describe("forwardablePath", () => {
  it("forwards the versioned API only", () => {
    expect(forwardablePath(["v1", "turns"])).toBe("v1/turns");
    expect(forwardablePath(["v1", "conversations", "conv_1", "turns"])).toBe("v1/conversations/conv_1/turns");
  });

  it("never forwards sign-in, health or the feedback board", () => {
    expect(forwardablePath(["v1", "auth", "login"])).toBeNull();
    expect(forwardablePath(["v1", "health"])).toBeNull();
    expect(forwardablePath(["v1", "feedback"])).toBeNull();
    expect(forwardablePath(["v1", "feedback", "fb_1", "replies"])).toBeNull();
  });

  it("encodes each segment again so a dot segment cannot be smuggled in", () => {
    const sent = forwardablePath(["v1", "%2e%2e", "auth", "login"]);
    expect(sent).toBe("v1/%252e%252e/auth/login");
    expect(new URL(`http://logs.test/api/${sent}`).pathname).toBe("/api/v1/%252e%252e/auth/login");
    expect(forwardablePath(["v1", "auth?x"])).toBe("v1/auth%3Fx");
    expect(forwardablePath(["v1", "analytics?"])).toBe("v1/analytics%3F");
    expect(forwardablePath(["v1", "conversations", "對話 1", "turns"])).toBe("v1/conversations/%E5%B0%8D%E8%A9%B1%201/turns");
    expect(forwardablePath(["v1", "a" + String.fromCharCode(0) + "b"])).toBeNull();
  });

  it("refuses sign-in, health, traversal and unversioned paths", () => {
    for (const segments of [[], ["v1", "auth", "login"], ["v1", "auth"], ["v1", "health"], ["v1", "..", "x"], ["v1", "a/b"],
      ["v1", ""], ["docs"], ["openapi.json"], ["v1", "a" + String.fromCharCode(92) + "b"]]) {
      expect(forwardablePath(segments)).toBeNull();
    }
  });
});

describe("needsAdmin", () => {
  it("matches whole path segments", () => {
    expect(needsAdmin("v1/analytics")).toBe(true);
    expect(needsAdmin("v1/analytics/latency")).toBe(true);
    expect(needsAdmin("v1/administrators")).toBe(false);
    expect(needsAdmin("v1/turns")).toBe(false);
  });
});

describe("nameKey", () => {
  it("ignores case and punctuation but keeps non-Latin letters", () => {
    expect(nameKey("AI_Based Research")).toBe(nameKey("AI-based Research"));
    expect(nameKey("餐廳 A")).toBe("餐廳a");
    expect(nameKey("!!! ---")).toBe("");
  });
});

describe("projectAliases", () => {
  const org = "Research Group";
  const studio: ScopeProject[] = [
    { id: "p1", name: "AI_Based Research", organizationId: "o1", organizationName: org },
    { id: "p2", name: "Kindergarten", organizationId: "o1", organizationName: org },
    { id: "p3", name: "AI based studies", organizationId: "o1", organizationName: org },
  ];
  const agentProject = new Map([["pmpt_a", "p1"], ["pmpt_b", "p2"], ["pmpt_c", "p3"]]);
  const aliases = (logsAgents: LogsAgentRef[], list = studio) => projectAliases({ projects: list, agentProject, logsAgents });

  it("names the spelling Logs holds for a project's agents when it differs only in case and punctuation", () => {
    expect(aliases([{ promptId: "pmpt_a", org, project: "AI-based Research" }]))
      .toEqual(new Map([["p1", [[org, "AI-based Research"]]]]));
  });

  it("lists each spelling once however many agents carry it", () => {
    const refs = ["pmpt_a", "pmpt_a"].map((promptId) => ({ promptId, org, project: "AI-based Research" }));
    expect(aliases(refs).get("p1")).toEqual([[org, "AI-based Research"]]);
  });

  it("ignores a spelling that is the exact name of any Studio project", () => {
    const withTwin = [...studio, { id: "p4", name: "AI-based Research", organizationId: "o1", organizationName: org }];
    expect(aliases([{ promptId: "pmpt_a", org, project: "AI-based Research" }], withTwin).size).toBe(0);
    expect(aliases([{ promptId: "pmpt_a", org, project: "Kindergarten" }]).size).toBe(0);
  });

  it("ignores a spelling that differs by more than case and punctuation", () => {
    expect(aliases([{ promptId: "pmpt_a", org, project: "AI Based Research Lab" }]).size).toBe(0);
    expect(aliases([{ promptId: "pmpt_a", org: "Another Group", project: "AI-based Research" }]).size).toBe(0);
  });

  it("ignores an agent that Studio does not keep in the project, so an alias never reaches another project", () => {
    // pmpt_b is Kindergarten's in Studio; Logs files it under a spelling of the first project's name.
    expect(aliases([{ promptId: "pmpt_b", org, project: "AI-based Research" }]).size).toBe(0);
    expect(aliases([{ promptId: "pmpt_unknown", org, project: "AI-based Research" }]).size).toBe(0);
  });

  it("names nothing when another Studio project of the organization has the same name apart from case and punctuation", () => {
    const twin: ScopeProject[] = [...studio, { id: "p5", name: "AI Based Research", organizationId: "o1", organizationName: org }];
    expect(aliases([{ promptId: "pmpt_a", org, project: "AI-based Research" }], twin).size).toBe(0);
    // The same name in another organization is a different project.
    const elsewhere: ScopeProject[] = [...studio, { id: "p6", name: "AI Based Research", organizationId: "o2", organizationName: "Other Group" }];
    expect(aliases([{ promptId: "pmpt_a", org, project: "AI-based Research" }], elsewhere).size).toBe(1);
  });

  it("names nothing when Logs files an agent of another Studio project under the same spelling", () => {
    const refs: LogsAgentRef[] = [
      { promptId: "pmpt_a", org, project: "AI-based Research" },
      { promptId: "pmpt_b", org, project: "AI-based Research" },
    ];
    expect(aliases(refs).size).toBe(0);
    // An agent Studio does not know says nothing about ownership, so it does not block the spelling.
    expect(aliases([refs[0], { promptId: "pmpt_gone", org, project: "AI-based Research" }]).size).toBe(1);
  });

  it("never names a project whose organization name has no letters or digits", () => {
    const odd: ScopeProject[] = [{ id: "p9", name: "Research", organizationId: "o9", organizationName: "---" }];
    const map = projectAliases({ projects: odd, agentProject: new Map([["pmpt_z", "p9"]]), logsAgents: [{ promptId: "pmpt_z", org: "___", project: "research" }] });
    expect(map.size).toBe(0);
  });

  it("never names a project whose name has no letters or digits", () => {
    const odd: ScopeProject[] = [{ id: "p9", name: "---", organizationId: "o1", organizationName: org }];
    const map = projectAliases({ projects: odd, agentProject: new Map([["pmpt_z", "p9"]]), logsAgents: [{ promptId: "pmpt_z", org, project: "___" }] });
    expect(map.size).toBe(0);
  });
});

describe("logsCaller aliases", () => {
  const aliases = new Map<string, [string, string][]>([["p1", [["RCSL", "餐廳 (old)"]]], ["p2", [["RCSL", "櫃台 (old)"]]]]);

  it("adds a project's other spellings beside its own name", () => {
    expect(logsCaller({ ...base, isAdmin: false, readable: new Set(["p1"]), filter: {}, aliases }))
      .toEqual({ kind: "scoped", pairs: [["RCSL", "餐廳"], ["RCSL", "餐廳 (old)"]] });
  });

  it("adds the aliases of the selected project only, and none for a project the caller may not read", () => {
    expect(logsCaller({ ...base, isAdmin: true, readable: null, filter: { project: "p2" }, aliases }))
      .toEqual({ kind: "scoped", pairs: [["RCSL", "櫃台"], ["RCSL", "櫃台 (old)"]] });
    expect(logsCaller({ ...base, isAdmin: false, readable: new Set(["p1"]), filter: { project: "p2" }, aliases }))
      .toEqual({ kind: "scoped", pairs: [] });
  });

  it("leaves an administrator with no filter unscoped", () => {
    expect(logsCaller({ ...base, isAdmin: true, readable: null, filter: {}, aliases })).toEqual({ kind: "admin" });
  });
});

describe("parseLogsAgents", () => {
  it("reads the agent list and skips entries without the three names", () => {
    expect(parseLogsAgents([{ prompt_id: "pmpt_a", org: "O", project: "P", name: "x" }, { prompt_id: "pmpt_b", org: "O" }]))
      .toEqual([{ promptId: "pmpt_a", org: "O", project: "P" }]);
  });

  it("refuses a body that is not a list of objects", () => {
    expect(parseLogsAgents({ items: [] })).toBeNull();
    expect(parseLogsAgents(null)).toBeNull();
    expect(parseLogsAgents([null])).toBeNull();
  });
});
