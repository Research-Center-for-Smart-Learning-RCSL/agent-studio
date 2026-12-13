import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DriftState } from "../src/app/(app)/admin/use-registry-drift";

vi.mock("../src/lib/i18n-client", () => ({
  useI18n: () => ({ locale: "zh-Hant", t: (key: string) => key }),
}));
vi.mock("../src/app/actions", () => ({}));

const { ProjectKeysTab, entryWorkspace } = await import("../src/app/(app)/admin/project-keys-tab");

const ready: DriftState = { drift: { pending: [], known: [] }, failed: false, reload: () => {} };
function render(isAdmin: boolean, workspace: "projects" | "review", drift = ready) {
  return renderToStaticMarkup(
    <ProjectKeysTab isAdmin={isAdmin} workspace={workspace} onWorkspace={() => {}} organizations={[]} projects={[]}
      drift={drift} act={async () => ({ ok: false, error: "unused" })} />,
  );
}

describe("project key workspaces", () => {
  it("keeps project search and its filters off the review queue", () => {
    const html = render(true, "review");
    expect(html).toContain("目前沒有待處理的登錄表金鑰");
    expect(html).toContain("從登錄表匯入");
    expect(html).not.toContain("搜尋組織或專案");
  });

  it("distinguishes a failed registry request from an empty queue and offers a retry", () => {
    const html = render(true, "review", { ...ready, drift: null, failed: true });
    expect(html).toContain("無法載入登錄表待處理清單");
    expect(html).toMatch(/重\s*試/);
    expect(html).not.toContain("目前沒有待處理的登錄表金鑰");
  });

  it("always gives organization managers the project list without registry review controls", () => {
    const html = render(false, "review");
    expect(html).toContain("搜尋組織或專案");
    expect(html).not.toContain("登錄表待處理");
    expect(html).not.toContain("從登錄表匯入");
  });

  it("keeps the registry review mounted but hidden while the projects are shown, so a report and typed organization ids survive the switch", () => {
    const hidden = render(true, "projects");
    const wrapper = hidden.indexOf('<div hidden="">');
    expect(wrapper).toBeGreaterThanOrEqual(0);
    expect(hidden.indexOf("從登錄表匯入")).toBeGreaterThan(wrapper);
    expect(hidden.indexOf("從登錄表匯入")).toBeLessThan(hidden.indexOf("搜尋組織或專案"));
    expect(hidden).toContain("搜尋組織或專案");
    expect(render(true, "review")).not.toContain("hidden=\"\"");
  });

  it("lands on the review only for an administrator with something awaiting", () => {
    expect(entryWorkspace(true, 3)).toBe("review");
    expect(entryWorkspace(true, 0)).toBe("projects");
    expect(entryWorkspace(false, 3)).toBe("projects");
  });
});
