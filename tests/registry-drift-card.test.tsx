import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DriftItem, RegistryDrift } from "../src/lib/registry-drift";

vi.mock("../src/lib/i18n-client", () => ({
  useI18n: () => ({ locale: "zh-Hant", t: (key: string, args: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }),
}));
vi.mock("../src/app/actions", () => ({ acknowledgeRegistryDriftAction: vi.fn() }));

const { App } = await import("antd");
const { RegistryDriftCard } = await import("../src/app/(app)/admin/registry-drift-card");

let next = 1;
const item = (over: Partial<DriftItem> = {}): DriftItem => {
  const n = next++;
  return { id: String(n).padStart(16, "0"), fingerprint: String(n).padStart(8, "a"), lastFour: String(n).repeat(4).slice(0, 4), organization: `Team ${n}`, project: `Project ${n}`, kind: "unchecked", firstSeenAt: "2026-12-05T20:00:00Z", acknowledgedAt: null, acknowledgedBy: null, ...over };
};
const render = (drift: RegistryDrift | null) =>
  renderToStaticMarkup(
    <App>
      <RegistryDriftCard drift={drift} act={(async () => ({ ok: true })) as never} onChanged={() => {}} onOpenImport={() => {}} />
    </App>,
  );
const known = (over: Partial<DriftItem> = {}) => item({ acknowledgedAt: "2026-12-06T01:00:00Z", acknowledgedBy: "admin@example.com", ...over });

describe("the registry keys Studio never took in, on the keys tab", () => {
  it("shows nothing until the registry has been read, and nothing when there is nothing to report", () => {
    expect(render(null)).not.toContain("登錄表有");
    expect(render({ pending: [], known: [] })).not.toContain("ant-alert");
    expect(render({ pending: [], known: [] })).not.toContain("已知的");
  });

  it("says how many keys the registry has that Studio does not and that the tablets still get them", () => {
    const html = render({ pending: [item(), item({ kind: "not_project_key" }), item({ kind: "refused" }), item({ kind: "unknown_project" })], known: [] });
    expect(html).toContain("登錄表有 4 把 Studio 沒有的金鑰");
    expect(html).toContain("平板仍會拿到這些金鑰");
    for (const text of ["Team 1 / Project 1", "尚未驗證", "非專案金鑰", "OpenAI 未確認", "專案不在 Studio", "Studio 首次發現", "2026/12/06"]) expect(html).toContain(text);
    // Nothing is called importable: a key can only be said to be so after OpenAI has confirmed it, and then it is stored.
    expect(html).not.toContain("可匯入");
  });

  it("offers to mark each key and all of them as known", () => {
    const html = render({ pending: [item(), item()], known: [] });
    expect((html.match(/標為已知/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(html).toContain("全部標為已知");
  });

  it("offers to open the import for every key it could still check or bring in, and not for one that is not a project key", () => {
    for (const kind of ["unchecked", "refused", "unknown_project"] as const) expect(render({ pending: [item({ kind })], known: [] }), kind).toContain("開啟匯入工具");
    expect(render({ pending: [item({ kind: "not_project_key" })], known: [] })).not.toContain("開啟匯入工具");
  });

  it("keeps the ones marked as known out of the count and behind a heading", () => {
    const html = render({ pending: [item()], known: [known(), known()] });
    expect(html).toContain("登錄表有 1 把 Studio 沒有的金鑰");
    expect(html).toContain("已知的 2 筆");
  });

  it("shows only the known ones when none is left to deal with, without the warning", () => {
    const html = render({ pending: [], known: [known()] });
    expect(html).not.toContain("登錄表有");
    expect(html).toContain("已知的 1 筆");
  });

  it("writes no key, only its last four characters and the start of its fingerprint", () => {
    const html = render({ pending: [item({ lastFour: "9876", fingerprint: "deadbeef" })], known: [] });
    expect(html).toContain("…9876");
    expect(html).toContain("deadbeef");
    expect(html).not.toContain("sk-");
  });
});
