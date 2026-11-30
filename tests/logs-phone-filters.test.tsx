import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyFilters, hiddenFilterCount } from "../src/lib/logs-format";

let phone = true;
vi.mock("../src/lib/use-media-query", () => ({ PHONE_QUERY: "phone", useMediaQuery: () => phone }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../src/app/(app)/logs/logs-client", () => ({
  useLogsResource: () => ({ data: undefined, loading: false }),
  LogsError: class extends Error {},
}));

const { FilterBar } = await import("../src/app/(app)/logs/logs-filters");

const bar = (patch: Partial<typeof emptyFilters> = {}) =>
  renderToStaticMarkup(<FilterBar filters={{ ...emptyFilters, ...patch }} set={() => {}} reset={() => {}} bad={false} showStatus searchPlaceholder="search" />);

describe("filter bar on a phone", () => {
  it("keeps search and the runtime switch in view and puts the rest behind a Filters button", () => {
    phone = true;
    const html = bar();
    expect(html).toContain("search");
    expect(html).toContain("實體機器人");
    expect(html).toContain("filtersToggle");
    expect(html).not.toContain("只看書籤");
    expect(html).not.toContain('type="date"');
  });

  it("opens the secondary filters by itself when one is set, and counts them on the button", () => {
    phone = true;
    const html = bar({ since: "2026-11-01", status: "failed" });
    expect(html).toContain("(2)");
    expect(html).toContain("只看書籤");
    expect(html).toContain('type="date"');
  });

  it("groups the two dates as one labelled range, From before To, with the time zone said", () => {
    phone = false;
    const html = bar();
    const group = /<div[^>]*role="group"[^>]*aria-label="日期範圍"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
    expect(group).toContain("日期範圍");
    expect(group.indexOf('aria-label="起日"')).toBeGreaterThan(-1);
    expect(group.indexOf('aria-label="起日"')).toBeLessThan(group.indexOf('aria-label="迄日"'));
    expect(group).toContain("從");
    expect(group).toContain("到");
    expect(group).toContain("台北時間（UTC+8）");
  });

  it("counts only the filters the phone hides", () => {
    expect(hiddenFilterCount(emptyFilters)).toBe(0);
    expect(hiddenFilterCount({ ...emptyFilters, q: "x", runtime: "robot" })).toBe(0);
    expect(hiddenFilterCount({ ...emptyFilters, robot: "R", prompt: "p", bookmarked: "1", since: "a", until: "b", status: "ok", kind: "stt" })).toBe(7);
  });

  it("shows every filter and no Filters button on a wide screen", () => {
    phone = false;
    const html = bar();
    expect(html).toContain("只看書籤");
    expect(html).toContain('type="date"');
    expect(html).not.toContain("filtersToggle");
  });
});
