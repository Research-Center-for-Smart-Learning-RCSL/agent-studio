import { describe, expect, it } from "vitest";
import type { KeyView, ProjectKeysView, RegistryStatus } from "../src/lib/project-key-rows";
import { PAGE_SIZE, clampPage, pageOf, registryDiffers, startsOrganization, startsProject, tally, visibleRows } from "../src/lib/project-key-view";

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
