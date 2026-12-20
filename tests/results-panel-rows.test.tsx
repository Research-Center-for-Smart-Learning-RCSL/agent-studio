import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { StudentCounts } from "../src/lib/class-report";
import { reportRows } from "../src/lib/class-report";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { ResultsPanel } = await import("../src/app/(app)/classes/[id]/results-panel");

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

  it("shows the figures and a light for a student who can be looked up", () => {
    expect(cells(html, "a")).toEqual(["a", "Name a", "9", "9", "0", "0", "0", "1", "9", "2026-12-02", "已達標", "1/11 個 Agent 達標，共 1 個"]);
  });

  it("shows a dash, and no light, for a student who is not bound and for one whose account id is unknown, each saying which", () => {
    expect(cells(html, "b")).toEqual(["b", "Name b", "–", "–", "–", "–", "–", "–", "–", "–", "未綁定", "–無資料"]);
    expect(cells(html, "c")).toEqual(["c", "Name c", "–", "–", "–", "–", "–", "–", "–", "–", "帳號未知", "–無資料"]);
  });

  it("counts only the lights there are in the class summary", () => {
    expect(html).toContain("已達標 1 位");
    expect(html).toContain("需要關注 0 位");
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
    expect(cells(html, "a")).toEqual(["a", "Name a", "0", "0", "0", "0", "0", "0", "無", "未使用", "未指派 agent", "–無資料"]);
    expect(cells(html, "b")[10]).toBe("未綁定");
  });
});
