import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { StudentCounts } from "../src/lib/class-report";
import { reportRows } from "../src/lib/class-report";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { ResultsPanel, RowDetails, cardCounts, rowExpansion, toggleStatus } = await import("../src/app/(app)/classes/[id]/results-panel");

const settings = { countedInputs: ["text", "next_button", "touch", "attachment"] as const, redThreshold: 3, yellowThreshold: 6 };
const none = { text: 0, next_button: 0, touch: 0, attachment: 0 };
const student = (rosterId: string, state: StudentCounts["state"], text = 0): StudentCounts => ({ rosterId, studentNo: rosterId, name: `Name ${rosterId}`, state, byKind: { ...none, text }, conversations: text > 0 ? 1 : 0, lastUsed: text > 0 ? "2026-12-02" : null, byAgent: state === "ready" ? { agt_1: { byKind: { ...none, text }, conversations: text > 0 ? 1 : 0, lastUsed: text > 0 ? "2026-12-02" : null } } : {} });

type Status = "ok" | "unconfigured" | "unavailable" | "tooLarge" | "rejected";
const render = (status: Status, students: StudentCounts[] = [], noAgents = false) =>
  renderToStaticMarkup(
    <ResultsPanel classId="11111111-1111-4111-8111-111111111111" agents={[]} agentId={null} unknownAgent={false} ownThresholds={false} status={status} noAgents={noAgents} rows={reportRows(students, settings)} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={[...settings.countedInputs]} />,
  );
const cells = (html: string, rosterId: string) => {
  const row = html.match(new RegExp(`<tr[^>]*data-row-key="${rosterId}"[^>]*>[\\s\\S]*?</tr>`))?.[0] ?? "";
  return [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
};

describe("the rows of the results table", () => {
  const html = render("ok", [student("a", "ready", 9), student("b", "unbound"), student("c", "noAccount")]);

  // The first cell holds the button that opens the row, or its hidden placeholder.
  it("shows the figures and a light for a student who can be looked up", () => {
    expect(cells(html, "a")).toEqual(["", "a", "Name a", "9", "已達標", "1/11 個 Agent 達標，共 1 個", "2026-12-02"]);
  });

  it("shows a dash, and no light, for a student who is not bound and for one whose account id is unknown, each saying which", () => {
    expect(cells(html, "b")).toEqual(["", "b", "Name b", "–", "未綁定", "–無資料", "–"]);
    expect(cells(html, "c")).toEqual(["", "c", "Name c", "–", "帳號未知", "–無資料", "–"]);
  });

  it("opens a row with figures, and only such a row, to its details", () => {
    const row = (rosterId: string) => html.match(new RegExp(`<tr[^>]*data-row-key="${rosterId}"[^>]*>[\\s\\S]*?</tr>`))?.[0] ?? "";
    expect(row("a")).toMatch(/<button[^>]*ant-table-row-expand-icon-collapsed/);
    // antd keeps a hidden placeholder in a row that cannot open, so the columns stay aligned.
    for (const id of ["b", "c"]) {
      expect(row(id), id).toContain("ant-table-row-expand-icon-spaced");
      expect(row(id), id).not.toContain("ant-table-row-expand-icon-collapsed");
    }
  });

  it("keeps the details out of the table's columns", () => {
    for (const heading of ["對話數", "平均輪次", "Next 按鈕", "附件"]) expect(html, heading).not.toContain(`${heading}</th>`);
  });

  it("counts only the lights there are in the class summary", () => {
    expect(html).toContain("已達標 1 位");
    expect(html).toContain("需要關注 0 位");
    // b is not bound and c's account is unknown: both have no status.
    expect(html).toContain('aria-label="沒有狀態 2 位"');
  });

  it("states the range of each status and links to the settings that set them", () => {
    expect(html).toContain("需要關注 0–2 次 · 持續觀察 3–5 次 · 已達標 6 次以上");
    expect(html).toContain('href="/classes/11111111-1111-4111-8111-111111111111?tab=settings#interaction-settings"');
    expect(html).toContain("不會發送任何通知");
  });

  it("sorts a row without a light below every row with one, whatever its figures", () => {
    // The sorter compares effective counts with -1 for no light: a ready student with 0 is above a student with none.
    const rows = reportRows([student("r", "ready", 0), student("u", "unbound")], settings);
    const sorter = (a: (typeof rows)[number], b: (typeof rows)[number]) => (a.light ? a.effective : -1) - (b.light ? b.effective : -1);
    expect(rows.slice().sort(sorter).map((r) => r.rosterId)).toEqual(["u", "r"]);
    expect(rows.slice().sort((a, b) => sorter(b, a)).map((r) => r.rosterId)).toEqual(["r", "u"]);
  });
});

describe("when Logs gave no figures", () => {
  const messages: Record<Exclude<Status, "ok">, string> = {
    unconfigured: "尚未連接 Logs，這裡不能顯示用量。",
    unavailable: "暫時讀不到 Logs，請稍後重新整理。",
    tooLarge: "這個班涉及的專案太多，無法查詢。",
    rejected: "Logs 拒絕了這次查詢，重新整理也不會改變，請通知管理員。",
  };

  it.each(Object.entries(messages))("says %s, and shows no table, no light summary and no download", (status, message) => {
    const html = render(status as Status, [student("a", "ready", 9)]);
    expect(html).toContain(message);
    expect(html).not.toContain("<table");
    expect(html).not.toContain("全班互動概況");
    expect(html).not.toContain("下載 Excel");
  });

  it("says one thing for each reason, not the same for all", () => {
    const shown = (Object.keys(messages) as Exclude<Status, "ok">[]).map((status) => Object.values(messages).filter((m) => render(status).includes(m)));
    expect(shown.map((s) => s.length)).toEqual([1, 1, 1, 1]);
  });

  it("does not say there is a problem when there is none", () => {
    const html = render("ok", [student("a", "ready", 9)]);
    for (const message of Object.values(messages)) expect(html).not.toContain(message);
  });
});

describe("a class that was given no agent", () => {
  const html = render("ok", [student("a", "noAgents"), student("b", "unbound")], true);

  it("says so, and gives no light and no light summary, since there is nothing to count", () => {
    expect(html).toContain("這個班還沒有指派 agent，沒有用量可看。");
    expect(html).not.toContain("全班互動概況");
    expect(html).not.toMatch(/(需要關注|持續觀察|已達標) \d+ 位/);
    expect(html).not.toMatch(/ant-tag[^>]*>(<[^>]+>)*(需要關注|持續觀察|已達標)</);
  });

  it("lists the students all the same, with true zeros for a bound student and a dash for the rest", () => {
    expect(cells(html, "a")).toEqual(["", "a", "Name a", "0", "未指派 agent", "–無資料", "未使用"]);
    expect(cells(html, "b")[4]).toBe("未綁定");
  });

  it("opens the row of a bound student, whose zeros are true, and not the row of one who is not bound", () => {
    const row = (rosterId: string) => html.match(new RegExp(`<tr[^>]*data-row-key="${rosterId}"[^>]*>[\\s\\S]*?</tr>`))?.[0] ?? "";
    expect(row("a")).toContain("ant-table-row-expand-icon-collapsed");
    expect(row("b")).toContain("ant-table-row-expand-icon-spaced");
  });

  it("does not offer cards to press, and says only that a row opens", () => {
    expect(html).toContain("點一列可以看互動細項。");
    expect(html).not.toContain("點上方的人數");
  });
});

describe("the details a row opens to", () => {
  const [row] = reportRows([{ ...student("a", "ready", 9), byKind: { text: 9, next_button: 2, touch: 0, attachment: 1 }, conversations: 3 }], settings);
  const pairs = (html: string) => [...html.matchAll(/<div( class="[^"]*")?><dt>([^<]*)<\/dt><dd>([^<]*)<\/dd><\/div>/g)].map((m) => [m[2], m[3], Boolean(m[1])]);

  it("gives every kind of input, the conversations and the average turns, by name", () => {
    const html = renderToStaticMarkup(<RowDetails row={row} countedInputs={["text", "next_button", "touch", "attachment"]} />);
    expect(html).toContain('aria-label="Name a 的互動細項"');
    expect(pairs(html)).toEqual([
      ["文字輸入（含掃描、平板選項）", "9", false],
      ["Next 按鈕", "2", false],
      ["摸機器人", "0", false],
      ["附件", "1", false],
      ["對話數", "3", false],
      ["平均輪次", String(row.averageTurns), false],
    ]);
  });

  it("are what the table opens a row to, with the class's counted kinds", () => {
    const html = renderToStaticMarkup(<>{rowExpansion(["text"]).expandedRowRender(row)}</>);
    expect(pairs(html).slice(0, 2)).toEqual([["文字輸入（含掃描、平板選項）", "9", false], ["Next 按鈕（不計入）", "2", true]]);
  });

  it("marks a kind the class does not count, and dims it", () => {
    const html = renderToStaticMarkup(<RowDetails row={row} countedInputs={["text"]} />);
    expect(pairs(html).slice(0, 4)).toEqual([
      ["文字輸入（含掃描、平板選項）", "9", false],
      ["Next 按鈕（不計入）", "2", true],
      ["摸機器人（不計入）", "0", true],
      ["附件（不計入）", "1", true],
    ]);
  });
});

describe("the status cards", () => {
  it("count each status and, apart, the students with none", () => {
    const rows = reportRows([student("a", "ready", 9), student("r", "ready", 0), student("b", "unbound"), student("c", "noAccount"), student("n", "noAgents")], settings);
    expect(cardCounts(rows)).toEqual({ red: 1, yellow: 0, green: 1, none: 3 });
  });

  it("filter to the pressed status, and show everyone again when it is pressed twice", () => {
    expect(toggleStatus("all", "red")).toBe("red");
    expect(toggleStatus("red", "red")).toBe("all");
    expect(toggleStatus("red", "none")).toBe("none");
    expect(toggleStatus("none", "none")).toBe("all");
  });
});
