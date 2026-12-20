import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { ResultsPanel } = await import("../src/app/(app)/classes/[id]/results-panel");

const props = { classId: "11111111-1111-4111-8111-111111111111", agents: [], agentId: null, unknownAgent: false, ownThresholds: false, noAgents: false, rows: [], redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text"] as const };
const render = (status: "ok" | "unconfigured" | "unavailable" | "tooLarge", over: Partial<typeof props> = {}) => renderToStaticMarkup(<ResultsPanel {...props} {...over} countedInputs={[...props.countedInputs]} status={status} />);

describe("the results panel's download", () => {
  it("links to this class's file when Logs answered, as a plain link the browser downloads", () => {
    const html = render("ok");
    expect(html).toContain(`href="/api/classes/${props.classId}/results"`);
    expect(html).toContain("下載 Excel");
  });

  it("offers nothing to download when Logs did not answer, since the file would be of zeros that mean nothing", () => {
    for (const status of ["unconfigured", "unavailable", "tooLarge"] as const) {
      const html = render(status);
      expect(html).not.toContain("/results");
      expect(html).not.toContain("下載 Excel");
    }
  });

  it("is still offered when nothing has been given to the class, where the zeros are true", () => {
    expect(render("ok", { noAgents: true })).toContain("下載 Excel");
  });
});
