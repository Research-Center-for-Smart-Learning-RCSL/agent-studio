import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const { CompareControls } = await import("../src/app/(app)/agents/[id]/compare/compare-controls");

describe("version compare selectors", () => {
  it("names each selector for assistive technology", () => {
    const html = renderToStaticMarkup(<CompareControls agentId="agt_x" versions={[1, 2, 3]} a={1} b={2} />);
    expect(html).toContain('aria-label="起始版本"');
    expect(html).toContain('aria-label="目標版本"');
  });
});
