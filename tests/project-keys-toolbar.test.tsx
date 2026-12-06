import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ locale: "zh-Hant", t: (key: string) => key }) }));

const { ProjectKeysToolbar } = await import("../src/app/(app)/admin/project-keys-toolbar");

const lab = (id: string, name: string, projects: number) => ({ id, name, projects });
const render = (over: Partial<Parameters<typeof ProjectKeysToolbar>[0]> = {}) =>
  renderToStaticMarkup(
    <ProjectKeysToolbar
      phone={false}
      counts={{ all: 67, noKey: 23, registry: 8 }}
      registryAvailable
      filter="all"
      onFilter={() => {}}
      organizations={[lab("org-a", "Lab A", 3), lab("org-b", "Lab B", 5)]}
      organizationId={null}
      onOrganization={() => {}}
      search=""
      onSearch={() => {}}
      onAdd={() => {}}
      {...over}
    />,
  );

describe("the project keys toolbar", () => {
  it("offers the organization choice, which starts on all of them", () => {
    const html = render();
    expect(html).toContain('aria-label="組織"');
    expect(html).toContain("全部組織");
  });

  it("shows the chosen organization by name", () => {
    expect(render({ organizationId: "org-b" })).toContain("Lab B");
    expect(render({ organizationId: "org-b" })).not.toContain("全部組織");
  });

  it("leaves the choice out when there is only one organization, and while the projects are being read", () => {
    expect(render({ organizations: [lab("org-a", "Lab A", 3)] })).not.toContain('aria-label="組織"');
    expect(render({ organizations: [], counts: null })).not.toContain('aria-label="組織"');
  });

  it("says the search covers organizations as well as projects", () => {
    const html = render();
    expect(html).toContain('placeholder="搜尋組織或專案"');
    expect(html).not.toContain("搜尋專案");
  });

  it("counts the projects in each filter, and shows the registry one only while it applies", () => {
    const html = render();
    expect(html).toContain("全部 67");
    expect(html).toContain("尚無金鑰 23");
    expect(html).toContain("與登錄表不一致 8");
    expect(render({ registryAvailable: false })).not.toContain("與登錄表不一致");
    expect(render({ counts: { all: 67, noKey: 23, registry: 0 } })).not.toContain("與登錄表不一致");
  });

  it("shows no filter before the counts are known, but still the search and the add button", () => {
    const html = render({ counts: null });
    expect(html).not.toContain("全部 ");
    expect(html).toContain("新增金鑰");
    expect(html).toContain("搜尋組織或專案");
  });
});
