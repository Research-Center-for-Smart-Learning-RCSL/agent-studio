import { describe, expect, it } from "vitest";
import type { KeyView, ProjectKeysView, RegistryStatus } from "../src/lib/project-key-rows";
import { PAGE_SIZE, clampPage, effectiveFilter, inOrganization, keysView, organizationsOf, pageOf, registryDiffers, startsOrganization, startsProject, tally, visibleRows } from "../src/lib/project-key-view";

let nextKey = 1;
const key = (registry: RegistryStatus | null = "same"): KeyView => ({
  id: nextKey++,
  lastFour: "1234",
  fingerprint: "abcdef12",
  createdBy: "admin@example.com",
  createdAt: "2026-12-01T00:00:00Z",
  verifiedAt: null,
  registry,
});
const project = (organizationName: string, name: string, keys: KeyView[] = [], over: Partial<ProjectKeysView> = {}): ProjectKeysView => ({
  projectId: `proj_${organizationName}_${name}`,
  name,
  organizationId: `org-${organizationName}`,
  organizationName,
  keys,
  registryKeys: null,
  registryGaps: null,
  ...over,
});
const labels = (projects: ProjectKeysView[], filter: Parameters<typeof visibleRows>[1] = "all", search = "") =>
  visibleRows(projects, filter, search).map((row) => `${row.project.organizationName}/${row.project.name}${row.key ? `#${row.key.id}` : ""}`);

describe("the order of the project keys table", () => {
  it("puts group 2 before group 10, which a plain text sort does not", () => {
    const projects = ["第 10 組", "第 2 組", "第 1 組", "第 11 組"].map((name) => project("Lab", name));
    expect(labels(projects)).toEqual(["Lab/第 1 組", "Lab/第 2 組", "Lab/第 10 組", "Lab/第 11 組"]);
  });

  it("keeps the projects of one organization together, in the organizations' order", () => {
    const projects = [project("B", "x"), project("A", "z"), project("B", "a"), project("A", "b")];
    expect(labels(projects)).toEqual(["A/b", "A/z", "B/a", "B/x"]);
  });

  it("keeps two organizations that share a name in separate runs", () => {
    const projects = [project("Lab", "a", [], { organizationId: "org-2" }), project("Lab", "b", [], { organizationId: "org-1" }), project("Lab", "c", [], { organizationId: "org-2" })];
    const rows = visibleRows(projects, "all", "");
    expect(rows.map((row) => row.project.organizationId)).toEqual(["org-1", "org-2", "org-2"]);
    expect(rows.map((_, index) => startsOrganization(rows, index))).toEqual([true, true, false]);
  });

  it("does not depend on the order the server sent", () => {
    const projects = [project("A", "2"), project("A", "10"), project("B", "1")];
    expect(labels([...projects].reverse())).toEqual(labels(projects));
  });
});

describe("what the project keys table shows", () => {
  const withKeys = project("Lab", "Keyed", [key("same")]);
  const withoutKey = project("Lab", "Bare");
  const different = project("Lab", "Different", [key("same"), key("different")]);
  const missing = project("Other", "Missing", [key("missing")]);
  const unknown = project("Other", "Unknown", [key(null)]);
  const all = [withKeys, withoutKey, different, missing, unknown];

  it("shows a project without a key as one row, and a project with several keys as one row per key", () => {
    const rows = visibleRows([withoutKey, different], "all", "");
    expect(rows.map((row) => row.key?.id ?? null)).toEqual([null, different.keys[0].id, different.keys[1].id]);
  });

  it("keeps only the projects with no key", () => {
    expect(labels(all, "no_key")).toEqual(["Lab/Bare"]);
  });

  it("keeps the projects the registry differs on, whether it lists another key or none, and not those it cannot compare", () => {
    expect(registryDiffers(withKeys)).toBe(false);
    expect(registryDiffers(unknown)).toBe(false);
    expect(registryDiffers(withoutKey)).toBe(false);
    expect(registryDiffers(different)).toBe(true);
    expect(registryDiffers(missing)).toBe(true);
    expect(visibleRows(all, "registry", "").map((row) => row.project.name)).toEqual(["Different", "Different", "Missing"]);
  });

  it("searches the organization and the project name together, ignoring case and surrounding space", () => {
    expect(labels(all, "all", "  other ").map((label) => label.split("#")[0])).toEqual(["Other/Missing", "Other/Unknown"]);
    expect(labels(all, "all", "other missing").map((label) => label.split("#")[0])).toEqual(["Other/Missing"]);
    expect(labels(all, "all", "other/missing")).toEqual([]);
    expect(labels(all, "all", "bare")).toEqual(["Lab/Bare"]);
  });

  it("applies the filter and the search together", () => {
    expect(labels(all, "no_key", "Keyed")).toEqual([]);
    expect(labels(all, "registry", "miss").map((label) => label.split("#")[0])).toEqual(["Other/Missing"]);
  });

  it("counts projects, not rows", () => {
    expect(tally(all)).toEqual({ all: 5, noKey: 1, registry: 2 });
    expect(tally([])).toEqual({ all: 0, noKey: 0, registry: 0 });
  });
});

describe("where a run of rows begins", () => {
  it("writes an organization once per run and a project once per run of its keys", () => {
    const rows = visibleRows([project("A", "one", [key(), key()]), project("A", "two", [key()]), project("B", "three")], "all", "");
    expect(rows.map((_, index) => startsOrganization(rows, index))).toEqual([true, false, false, true]);
    expect(rows.map((_, index) => startsProject(rows, index))).toEqual([true, false, true, true]);
  });

  it("treats the first row of a page as a start, because the row before it is not on screen", () => {
    const rows = visibleRows([project("A", "one"), project("A", "two")], "all", "");
    expect(startsOrganization(rows.slice(1), 0)).toBe(true);
    expect(startsProject(rows.slice(1), 0)).toBe(true);
  });
});

describe("paging", () => {
  const rows = visibleRows(Array.from({ length: PAGE_SIZE * 2 + 3 }, (_, index) => project("Lab", `p${String(index).padStart(3, "0")}`)), "all", "");

  it("cuts the rows into pages of a fixed size, the last one shorter", () => {
    expect(pageOf(rows, 1)).toHaveLength(PAGE_SIZE);
    expect(pageOf(rows, 2)[0]).toBe(rows[PAGE_SIZE]);
    expect(pageOf(rows, 3)).toHaveLength(3);
  });

  it("falls back to a page that exists when the number is past the end or below the first", () => {
    expect(pageOf(rows, 9)).toEqual(pageOf(rows, 3));
    expect(pageOf(rows, 0)).toEqual(pageOf(rows, 1));
    expect(clampPage(0, 4)).toBe(1);
    expect(pageOf([], 4)).toEqual([]);
  });
});

describe("choosing an organization", () => {
  const projects = [
    project("Lab B", "b1", [key()]),
    project("Lab A", "a2"),
    project("Lab A", "a10", [key("different")]),
    project("Lab A", "a1", [key()]),
    project("Lab C", "c1"),
  ];

  it("lists each organization once, in the table's order, with its number of projects", () => {
    expect(organizationsOf(projects)).toEqual([
      { id: "org-Lab A", name: "Lab A", projects: 3 },
      { id: "org-Lab B", name: "Lab B", projects: 1 },
      { id: "org-Lab C", name: "Lab C", projects: 1 },
    ]);
    expect(organizationsOf([])).toEqual([]);
  });

  it("keeps two organizations that share a name apart", () => {
    const same = [project("Lab", "x", [], { organizationId: "org-2" }), project("Lab", "y", [], { organizationId: "org-1" }), project("Lab", "z", [], { organizationId: "org-2" })];
    expect(organizationsOf(same)).toEqual([
      { id: "org-1", name: "Lab", projects: 1 },
      { id: "org-2", name: "Lab", projects: 2 },
    ]);
  });

  it("keeps the projects of the chosen organization, or all of them when none is chosen", () => {
    expect(inOrganization(projects, "org-Lab A").map((p) => p.name)).toEqual(["a2", "a10", "a1"]);
    expect(inOrganization(projects, null)).toBe(projects);
    expect(inOrganization(projects, "org-gone")).toEqual([]);
  });

  it("narrows what the filters and the search see, and what the counts add up", () => {
    const lab = inOrganization(projects, "org-Lab A");
    expect(tally(lab)).toEqual({ all: 3, noKey: 1, registry: 1 });
    expect(tally(projects)).toEqual({ all: 5, noKey: 2, registry: 1 });
    expect(visibleRows(lab, "no_key", "").map((row) => row.project.name)).toEqual(["a2"]);
    expect(visibleRows(lab, "all", "a1").map((row) => row.project.name)).toEqual(["a1", "a10"]);
    expect(visibleRows(lab, "all", "lab b")).toEqual([]);
  });
});

describe("the filter in force", () => {
  it("keeps the filters that always apply", () => {
    expect(effectiveFilter("all", 0, false)).toBe("all");
    expect(effectiveFilter("no_key", 0, false)).toBe("no_key");
  });

  it("drops the registry filter when the registry is out of reach or differs on nothing, and keeps it otherwise", () => {
    expect(effectiveFilter("registry", 3, true)).toBe("registry");
    expect(effectiveFilter("registry", 0, true)).toBe("all");
    expect(effectiveFilter("registry", 3, false)).toBe("all");
  });
});

describe("what the tab shows", () => {
  const projects = [
    project("Lab A", "a1", [key("same")]),
    project("Lab A", "a2"),
    project("Lab A", "a3", [key("different")]),
    project("Lab B", "b1"),
    project("Lab B", "b2", [key("missing")]),
  ];
  const none = { filter: "all" as const, search: "", organizationId: null };

  it("shows every project, and every organization to choose from, until one is chosen", () => {
    const view = keysView(projects, none, true);
    expect(view.rows.map((row) => row.project.name)).toEqual(["a1", "a2", "a3", "b1", "b2"]);
    expect(view.choices.map((choice) => choice.name)).toEqual(["Lab A", "Lab B"]);
    expect(view.counts).toEqual({ all: 5, noKey: 2, registry: 2 });
    expect(view.organizationId).toBeNull();
  });

  it("narrows the table and the counts together to the chosen organization", () => {
    const view = keysView(projects, { ...none, organizationId: "org-Lab B" }, true);
    expect(view.rows.map((row) => row.project.name)).toEqual(["b1", "b2"]);
    expect(view.counts).toEqual({ all: 2, noKey: 1, registry: 1 });
    expect(view.choices).toHaveLength(2);
    expect(view.organizationId).toBe("org-Lab B");
  });

  it("applies the filter and the search inside the chosen organization", () => {
    expect(keysView(projects, { filter: "no_key", search: "", organizationId: "org-Lab A" }, true).rows.map((row) => row.project.name)).toEqual(["a2"]);
    expect(keysView(projects, { filter: "all", search: "b1", organizationId: "org-Lab A" }, true).rows).toEqual([]);
  });

  it("stops narrowing by an organization that is no longer among the projects", () => {
    const view = keysView(projects, { ...none, organizationId: "org-gone" }, true);
    expect(view.organizationId).toBeNull();
    expect(view.rows).toHaveLength(5);
  });

  it("drops the registry filter when the chosen organization has nothing the registry differs on", () => {
    expect(keysView(projects, { ...none, filter: "registry" }, true).rows.map((row) => row.project.name)).toEqual(["a3", "b2"]);
    const onlyClean = [project("Lab A", "a1", [key("same")]), project("Lab B", "b1", [key("missing")])];
    const view = keysView(onlyClean, { filter: "registry", search: "", organizationId: "org-Lab A" }, true);
    expect(view.filter).toBe("all");
    expect(view.rows.map((row) => row.project.name)).toEqual(["a1"]);
  });
});
