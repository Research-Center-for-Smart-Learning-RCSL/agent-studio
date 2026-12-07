import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/i18n-client", () => ({
  useI18n: () => ({ locale: "zh-Hant", t: (key: string, args: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, index) => String(args[Number(index)])) }),
}));
vi.mock("../src/app/actions", () => ({ importRegistryKeysAction: vi.fn() }));

const { RegistryMigration } = await import("../src/app/(app)/admin/registry-migration");
const { RegistryPreviewCard } = await import("../src/app/(app)/admin/registry-preview-card");

// The Tablet reads its keys from Studio since the proxy of api.rcsl.online was switched, so none of the text may still say
// that the devices read the registry or that a key must also be entered there.
const stale = ["更新前仍讀取", "也要登錄在 RCSL", "目前向登錄表讀取", "改由 Studio 回應後", "仍讀取登錄表", "讀不到這把金鑰"];

describe("what the registry tools say about who reads the keys", () => {
  it("tells an administrator that the tablet reads from Studio and that a key need not be entered in RCSL", () => {
    const html = renderToStaticMarkup(<RegistryMigration act={(async () => ({ ok: true })) as never} onChanged={() => {}} />);
    expect(html).toContain("平板向 Studio 讀取金鑰，新增的金鑰不必再登錄在 RCSL");
    for (const text of stale) expect(html).not.toContain(text);
  });

  it("describes the preview as what the tablet receives now", () => {
    const html = renderToStaticMarkup(<RegistryPreviewCard />);
    expect(html).toContain("平板現在向 Studio 讀取金鑰");
    for (const text of stale) expect(html).not.toContain(text);
  });
});

describe("what the registry comparison of a key says about the tablet", () => {
  // A tooltip is drawn only on hover, so its text cannot be rendered statically and is read from the component's source.
  it("keeps no stale claim in the tooltips of the comparison", () => {
    const source = readFileSync("src/app/(app)/admin/project-keys-table.tsx", "utf8");
    for (const text of stale) expect(source).not.toContain(text);
    expect(source).toContain("平板向 Studio 讀取，拿到的是 Studio 的金鑰，登錄表不需要更新");
    expect(source).toContain("平板向 Studio 讀取，仍會拿到這把金鑰");
  });
});
