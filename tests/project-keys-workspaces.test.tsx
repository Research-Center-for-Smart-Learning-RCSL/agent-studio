import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DriftState } from "../src/app/(app)/admin/use-registry-drift";

vi.mock("../src/lib/i18n-client", () => ({
  useI18n: () => ({ locale: "zh-Hant", t: (key: string) => key }),
}));
vi.mock("../src/app/actions", () => ({}));

const { ProjectKeysTab } = await import("../src/app/(app)/admin/project-keys-tab");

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
});
