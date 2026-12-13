import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { KeyView, ProjectKeysView, RegistryStatus } from "../src/lib/project-key-rows";
import { PAGE_SIZE, visibleRows } from "../src/lib/project-key-view";

vi.mock("../src/lib/i18n-client", () => ({
  useI18n: () => ({ locale: "zh-Hant", t: (key: string, args: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }),
}));

const { ProjectKeysTable } = await import("../src/app/(app)/admin/project-keys-table");

let nextKey = 1;
const key = (registry: RegistryStatus | null = "same", lastFour = "1234"): KeyView => ({
  id: nextKey++,
  lastFour,
  fingerprint: "abcdef12",
  createdBy: "admin@example.com",
  createdAt: "2026-12-01T00:00:00Z",
  verifiedAt: "2026-12-05T20:00:00Z",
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

const render = (projects: ProjectKeysView[], over: Partial<Parameters<typeof ProjectKeysTable>[0]> = {}) =>
  renderToStaticMarkup(
    <ProjectKeysTable
      rows={visibleRows(projects, "all", "")}
      page={1}
      onPage={() => {}}
      loading={false}
      phone={false}
      busy={null}
      onAdd={() => {}}
      onVerify={() => {}}
      onRevoke={() => {}}
      {...over}
    />,
  );
// Counts text that stands alone in an element, so a row key or attribute that happens to contain a name is not counted.
const count = (html: string, text: string) => html.split(`>${text}<`).length - 1;

describe("the project keys table on a wide screen", () => {
  const projects = [project("Org Alpha", "Proj One", [key("same", "1111"), key("different", "2222")]), project("Org Alpha", "Proj Two", [], { registryKeys: 2, registryGaps: { notProjectKey: 1, revoked: 0, elsewhere: 0, notHeld: 1 } }), project("Org Beta", "Proj Three", [key("missing", "3333")])];
  const html = render(projects);

  it("has a column each for organization, project, key, status, last verified and actions", () => {
    for (const title of ["組織", "專案", "金鑰", "登錄表比對", "上次驗證成功", "操作"]) expect(html).toContain(`>${title}</th>`);
  });

  it("writes an organization once for its run of rows, and a project once for its keys", () => {
    expect(count(html, "Org Alpha")).toBe(1);
    expect(count(html, "Org Beta")).toBe(1);
    expect(count(html, "Proj One")).toBe(1);
    expect(count(html, "…1111")).toBe(1);
    expect(count(html, "…2222")).toBe(1);
  });

  it("shows the registry comparison of each key, and a project with no key as waiting for one", () => {
    expect(html).toContain("一致");
    expect(html).toContain("不同");
    expect(html).toContain("登錄表沒有");
    expect(html).toContain("尚無金鑰");
    expect(html).toContain("登錄表有 1 把非專案金鑰");
    expect(html).toContain("登錄表有 1 把，Studio 尚未存入");
    expect(html).not.toContain("已在 Studio 撤銷");
  });

  it("offers to verify and revoke each key and to add a key only where there is none", () => {
    expect(count(html, "驗證") + count(html, "驗 證")).toBe(3);
    expect(count(html, "撤銷") + count(html, "撤 銷")).toBe(3);
    expect(count(html, "新增金鑰")).toBe(1);
  });

  it("shows the day a key was last verified in Taipei time, not the time of day", () => {
    expect(html).toContain("2026/12/06");
    expect(html).not.toContain("2026/12/06 04:00");
  });

  it("says why the registry lists a key Studio does not hold, one line per reason and none for a reason that does not apply", () => {
    const gaps = (over: Partial<NonNullable<ProjectKeysView["registryGaps"]>>) => ({ notProjectKey: 0, revoked: 0, elsewhere: 0, notHeld: 0, ...over });
    const only = (over: Partial<NonNullable<ProjectKeysView["registryGaps"]>>) => render([project("Org", "Proj", [], { registryGaps: gaps(over) })]);
    expect(only({ notProjectKey: 2 })).toContain("登錄表有 2 把非專案金鑰");
    expect(only({ notHeld: 3 })).toContain("登錄表有 3 把，Studio 尚未存入");
    expect(only({ elsewhere: 1 })).toContain("登錄表有 1 把，Studio 歸在其他專案");
    expect(only({ revoked: 1 })).toContain("登錄表有 1 把，已在 Studio 撤銷");
    const none = only({});
    expect(none).toContain("尚無金鑰");
    expect(none).not.toContain("登錄表有");
    expect(render([project("Org", "Proj", [], { registryGaps: null })])).not.toContain("登錄表有");
  });

  it("says so when no project matches", () => {
    expect(render([])).toContain("沒有符合的專案");
  });
});

describe("the project keys table on a phone", () => {
  const html = render([project("Org Alpha", "Proj One", [key("same", "1111")]), project("Org Alpha", "Proj Two")], { phone: true });

  it("keeps a column for the project and one for the actions, with the key and its status under the name", () => {
    for (const title of ["專案", "操作"]) expect(html).toContain(`>${title}</th>`);
    for (const title of ["組織", "金鑰", "登錄表比對", "上次驗證成功"]) expect(html).not.toContain(`>${title}</th>`);
    expect(html).toContain("一致");
    expect(html).toContain("尚無金鑰");
  });

  it("names the organization above each project and still tells a project's keys apart", () => {
    expect(count(html, "Org Alpha")).toBe(2);
    expect(html).toContain("…1111");
  });
});

describe("paging the project keys table", () => {
  const projects = Array.from({ length: PAGE_SIZE + 5 }, (_, index) => project("Org Alpha", `Proj ${String(index).padStart(2, "0")}`));

  it("shows one page of rows", () => {
    const html = render(projects);
    expect(html.match(/>Proj \d\d</g)).toHaveLength(PAGE_SIZE);
    expect(html).toContain(">Proj 00<");
    expect(html).not.toContain(`>Proj ${PAGE_SIZE}<`);
  });

  it("names the organization again on the first row of the next page, whose previous row is out of sight", () => {
    const html = render(projects, { page: 2 });
    expect(html.match(/>Proj \d\d</g)).toHaveLength(5);
    expect(html).toContain(`>Proj ${PAGE_SIZE}<`);
    expect(count(html, "Org Alpha")).toBe(1);
  });

  it("finds the start of a run within the page, not within the whole list", () => {
    // A boundary between organizations sits among the first rows of the list, where a lookup that forgot the page would find it.
    const uneven = [...Array.from({ length: 2 }, (_, index) => project("Org Alpha", `Proj ${index}x`)), ...Array.from({ length: PAGE_SIZE + 3 }, (_, index) => project("Org Beta", `Proj ${String(index).padStart(2, "0")}`))];
    const html = render(uneven, { page: 2 });
    expect(html.match(/>Proj \d\d</g)).toHaveLength(5);
    expect(count(html, "Org Beta")).toBe(1);
    expect(count(html, "Org Alpha")).toBe(0);
  });

  it("shows the last page when the page asked for is past the end", () => {
    expect(render(projects, { page: 9 })).toContain(`>Proj ${PAGE_SIZE}<`);
  });

  it("has no pager when everything fits on one page", () => {
    expect(render(projects.slice(0, 3))).not.toContain("ant-pagination");
    expect(render(projects)).toContain("ant-pagination");
  });
});
