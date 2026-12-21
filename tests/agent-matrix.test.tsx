import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { matrixAttainment, matrixRows, reportRows, type ReportSettings } from "../src/lib/class-report";
import { classMatrixSheets, reportFileName } from "../src/lib/class-report-sheet";
import { addUp, type UsageItem } from "../src/lib/class-usage-rules";
import { xlsx } from "../src/lib/xlsx";
import { grid, readXlsx } from "./support/read-xlsx";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { MATRIX_VALUE, MatrixFullscreen, ResultsPanel, resultsHref, scopeHref } = await import("../src/app/(app)/classes/[id]/results-panel");
const { MatrixTable } = await import("../src/app/(app)/classes/[id]/matrix-table");

const t = (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));
const usage = (account: string, agent: string, text: number): UsageItem => ({ account, agent, turns: { text }, conversations: text > 0 ? 1 : 0, lastUsed: text > 0 ? "2026-12-02T10:00:00.000+08:00" : null });
const student = (rosterId: string, sub: string | null = `sub-${rosterId}`) => ({ rosterId, studentNo: rosterId, name: `Student ${rosterId}`, boundEmail: sub === null ? null : `${rosterId}@example.com`, boundSub: sub });
const settings = { countedInputs: ["text"] as const, redThreshold: 3, yellowThreshold: 6 } satisfies ReportSettings;
const ids = ["english", "math", "science"];

// The example of #97: thresholds of 3 and 6; D was given English and Math only.
const all = new Set(ids);
const own = new Map([["A", all], ["B", all], ["C", all], ["D", new Set(["english", "math"])]]);
const counts = addUp(["A", "B", "C", "D"].map((id) => student(id)), new Set(), own, [
  usage("sub-A", "english", 18), usage("sub-A", "math", 0), usage("sub-A", "science", 0),
  usage("sub-B", "english", 6), usage("sub-B", "math", 6), usage("sub-B", "science", 6),
  usage("sub-C", "english", 4), usage("sub-C", "math", 4), usage("sub-C", "science", 4),
  usage("sub-D", "english", 12), usage("sub-D", "math", 8),
]);
/** A table row's text, cell by cell, with the icons left out: what sighted and screen-reader users get, side by side. */
const rowText = (html: string, key: string) => {
  const found = html.match(new RegExp(`<tr[^>]*data-row-key="${key}"[^>]*>([\\s\\S]*?)</tr>`));
  if (!found) throw new Error(`no row ${key}`);
  return `|${found[1].replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, "|").replace(/\|+/g, "|").replace(/^\||\|$/g, "")}|`;
};
const tagsOf = (html: string, key: string) => [...(html.match(new RegExp(`<tr[^>]*data-row-key="${key}"[^>]*>([\\s\\S]*?)</tr>`))?.[1] ?? "").matchAll(/ant-tag-(error|warning|success)/g)].map((m) => m[1]);
const cellText = (cell: { effective: number; light: string } | null | undefined) => (cell === undefined ? "–" : cell === null ? "not given" : `${cell.effective} ${cell.light}`);

describe("the comparison of every agent", () => {
  const rows = matrixRows(counts, settings, ids);

  it("gives the cells and targets of the example in #97", () => {
    expect(rows.map((row) => [row.rosterId, ...ids.map((id) => cellText(row.cells[id])), row.targets && `${row.targets.met}/${row.targets.of}`])).toEqual([
      ["A", "18 green", "0 red", "0 red", "1/3"],
      ["B", "6 green", "6 green", "6 green", "3/3"],
      ["C", "4 yellow", "4 yellow", "4 yellow", "0/3"],
      ["D", "12 green", "8 green", "not given", "2/2"],
    ]);
  });

  it("counts each agent's attainment over the students who were given it", () => {
    expect(matrixAttainment(rows, ids)).toEqual({ english: { met: 3, of: 4 }, math: { met: 2, of: 4 }, science: { met: 1, of: 3 } });
  });

  it("agrees with the overview on the overall status and the targets", () => {
    const overview = reportRows(counts, settings);
    expect(rows.map((row) => [row.light, row.targets])).toEqual(overview.map((row) => [row.light, row.targets]));
  });

  it("uses each agent's own thresholds in its cells", () => {
    const own = matrixRows(counts, { ...settings, agentThresholds: new Map([["english", { redThreshold: 10, yellowThreshold: 20 }]]) }, ids);
    expect(own.map((row) => cellText(row.cells.english))).toEqual(["18 yellow", "6 red", "4 red", "12 yellow"]);
    expect(own.map((row) => row.targets?.met)).toEqual([0, 2, 0, 1]);
  });

  it("keeps a true zero, an agent not given, and a student who cannot be looked up apart", () => {
    const mixed = addUp([student("Z"), student("U", null), { ...student("N"), boundSub: null }, student("E")], new Set(), new Map([["Z", new Set(["english"])]]), []);
    const [zero, unbound, unknown, none] = matrixRows(mixed, settings, ["english", "math"]);
    expect([cellText(zero.cells.english), cellText(zero.cells.math)]).toEqual(["0 red", "not given"]);
    expect([unbound.cells, unknown.cells]).toEqual([{}, {}]);
    expect([unbound.state, unknown.state]).toEqual(["unbound", "noAccount"]);
    // A bound student with no agent at all has every agent not given, not a dash.
    expect(none).toMatchObject({ state: "noAgents", cells: { english: null, math: null }, targets: null });
  });

  it("calls the rate unknown, not zero, when nobody can be counted for an agent", () => {
    const rate = matrixAttainment(matrixRows(addUp([student("U", null)], all, new Map(), []), settings, ids), ids);
    expect(rate.english).toEqual({ met: 0, of: 0 });
  });
});

describe("the comparison on the tab", () => {
  const agents = [
    { id: "english", name: "English", projectName: "Lang", classWide: true, students: 0, own: true },
    { id: "math", name: "Quiz", projectName: "STEM", classWide: true, students: 0, own: false },
    { id: "science", name: "Quiz", projectName: "STEM", classWide: true, students: 0, own: false },
  ];
  const render = (rows = matrixRows(counts, settings, ids), attainment = matrixAttainment(rows, ids), overview = reportRows(counts, settings)) =>
    renderToStaticMarkup(
      <ResultsPanel classId="c" agents={agents} agentId={null} matrix={{ rows, attainment }} unknownAgent={false} ownThresholds={false} status="ok" noAgents={false}
        rows={overview} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
    );

  it("heads each column by its agent, telling apart two that read the same, and keeps the student in view", () => {
    const html = render();
    expect(html).toContain("English（Lang）");
    expect(html).toContain("Quiz（STEM） math");
    expect(html).toContain("Quiz（STEM） science");
    for (const heading of ["學號", "姓名"]) expect(html, heading).toMatch(new RegExp(`<th class="[^"]*ant-table-cell-fix-start[^"]*"[^>]*>(<span[^>]*>)?${heading}(</span>)?</th>`));
    // The name heads its row for screen readers, and stays fixed while doing so.
    expect(html).toMatch(/<th class="[^"]*ant-table-cell-fix-start[^"]*"[^>]*scope="row"><span class="[^"]*matrixName[^"]*">Student A<\/span><\/th>/);
  });

  it("gives every cell its count and status, in words and in colour, and every student their targets", () => {
    const html = render();
    expect(rowText(html, "A")).toBe("|A|Student A|18|English（Lang）：18 次，已達標|0|Quiz（STEM） math：0 次，需要關注|0|Quiz（STEM） science：0 次，需要關注|1/3|1 個 Agent 達標，共 3 個|");
    expect(tagsOf(html, "A")).toEqual(["success", "error", "error"]);
    expect(rowText(html, "C")).toBe("|C|Student C|4|English（Lang）：4 次，持續觀察|4|Quiz（STEM） math：4 次，持續觀察|4|Quiz（STEM） science：4 次，持續觀察|0/3|0 個 Agent 達標，共 3 個|");
    expect(tagsOf(html, "C")).toEqual(["warning", "warning", "warning"]);
    expect(rowText(html, "D")).toBe("|D|Student D|12|English（Lang）：12 次，已達標|8|Quiz（STEM） math：8 次，已達標|未指派|Quiz（STEM） science：未指派|2/2|2 個 Agent 達標，共 2 個|");
  });

  it("tells a student who cannot be looked up, and one with no agent, from a zero", () => {
    const mixed = addUp([student("A"), student("U", null), { ...student("N"), boundSub: null }, student("E")], new Set(), new Map([["A", all]]), [usage("sub-A", "english", 0)]);
    const rows = matrixRows(mixed, settings, ids);
    const html = render(rows, matrixAttainment(rows, ids), reportRows(mixed, settings));
    expect(rowText(html, "A")).toBe("|A|Student A|0|English（Lang）：0 次，需要關注|0|Quiz（STEM） math：0 次，需要關注|0|Quiz（STEM） science：0 次，需要關注|0/3|0 個 Agent 達標，共 3 個|");
    expect(rowText(html, "U")).toBe("|U|Student U|–|English（Lang）：無資料|–|Quiz（STEM） math：無資料|–|Quiz（STEM） science：無資料|未綁定|");
    expect(rowText(html, "N")).toBe("|N|Student N|–|English（Lang）：無資料|–|Quiz（STEM） math：無資料|–|Quiz（STEM） science：無資料|帳號未知|");
    expect(rowText(html, "E")).toBe("|E|Student E|未指派|English（Lang）：未指派|未指派|Quiz（STEM） math：未指派|未指派|Quiz（STEM） science：未指派|未指派 agent|");
  });

  it("says each cell's status in words, the rate per agent, and unknown for an empty one", () => {
    const html = render();
    const summary = html.slice(html.indexOf("ant-table-summary"));
    expect(summary).toContain("全班達標率");
    for (const [shown, said] of [["3/4", "English（Lang）：3 位達標，共 4 位"], ["2/4", "Quiz（STEM） math：2 位達標，共 4 位"], ["1/3", "Quiz（STEM） science：1 位達標，共 3 位"]])
      expect(summary).toContain(`<span aria-hidden="true">${shown}</span><span class="${summary.match(/class="([^"]*srOnly[^"]*)"/)![1]}">${said}</span>`);
    const empty = render(matrixRows(addUp([student("U", null)], all, new Map(), []), settings, ids));
    expect(empty).toContain("English（Lang）：無法計算");
  });

  it("downloads the comparison, and leaves out the status filter and the overview's summary", () => {
    const html = render();
    expect(html).toContain('href="/api/classes/c/results?view=matrix"');
    expect(html).toContain("下載矩陣 Excel");
    expect(html).not.toContain("aria-pressed");
    // Its rows do not open, so its tip must not say they do.
    expect(html).not.toContain("點一列");
    expect(html).not.toContain("全班互動概況");
    expect(html).toContain("每個 Agent 用自己的門檻，沒有自訂的沿用班級門檻：需要關注 0–2 次");
    expect(html).toContain("（1 個 Agent 另有自訂門檻）");
    expect(html).toContain('title="比較所有 Agent（矩陣）"');
    expect(html).toContain("每格是學生和這個 Agent 的互動次數與狀態");
    for (const other of ["互動狀態看所有 agent 加起來的次數", "只計這個 agent 的互動", "（沿用班級門檻）", "（此 Agent 自訂）", "用於「達標 Agent」", "不套用搜尋和狀態篩選"])
      expect(html, other).not.toContain(other);
    expect(html).toContain("最下面的達標率也一律算全班");
    // The comparison is about each agent's thresholds, so its settings link goes to them.
    expect(html).toContain('href="/classes/c?tab=settings#agent-thresholds"');
  });

  it("keeps its heading below the page's header and its rate row at the bottom while the students scroll", () => {
    const rows = matrixRows(counts, settings, ids);
    const html = renderToStaticMarkup(
      <MatrixTable agents={ids.map((id) => ({ id, label: id }))} rows={rows} total={rows.length} attainment={matrixAttainment(rows, ids)} sticky={{ offsetHeader: 68 }} sort={null} onSortChange={() => {}} />,
    );
    expect(html).toMatch(/<div style="[^"]*top:68px[^"]*" class="ant-table-header ant-table-sticky-holder"><table[^>]*>(?:(?!<\/table>)[\s\S])*<thead/);
    expect(html).toMatch(/<div style="[^"]*bottom:0[^"]*" class="ant-table-summary ant-table-sticky-holder"><table[^>]*>(?:(?!<\/table>)[\s\S])*全班達標率/);
  });

  it("keeps the rates under their agents when no student is shown, by not fixing the rows apart", () => {
    const rows = matrixRows(counts, settings, ids);
    const table = (shown: typeof rows) =>
      renderToStaticMarkup(
        <MatrixTable agents={ids.map((id) => ({ id, label: id }))} rows={shown} total={rows.length} attainment={matrixAttainment(rows, ids)} sticky={{ offsetHeader: 68 }} sort={null} onSortChange={() => {}} />,
      );
    expect(table(rows)).toContain("ant-table-sticky-holder");
    const none = table([]);
    expect(none).not.toContain("ant-table-sticky-holder");
    expect(none).toContain("全班達標率");
  });

  it("orders the students by the order the page keeps, so the full-screen view opens in it", () => {
    const rows = matrixRows(counts, settings, ids);
    const html = renderToStaticMarkup(
      <MatrixTable agents={ids.map((id) => ({ id, label: id }))} rows={rows} total={rows.length} attainment={matrixAttainment(rows, ids)} sticky={{ offsetHeader: 0 }} sort={{ key: "english", order: "descend" }} onSortChange={() => {}} />,
    );
    expect([...html.matchAll(/data-row-key="([A-Z])"/g)].map((m) => m[1])).toEqual(["A", "D", "B", "C"]);
    expect(html).toMatch(/<th[^>]*aria-sort="descending"[^>]*>(?:(?!<\/th>)[\s\S])*english/);
  });

  it("opens full screen from the comparison alone", () => {
    expect(render()).toContain("全螢幕檢視");
    const one = renderToStaticMarkup(
      <ResultsPanel classId="c" agents={agents} agentId={null} unknownAgent={false} ownThresholds={false} status="ok" noAgents={false}
        rows={reportRows(counts, settings)} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
    );
    expect(one).not.toContain("全螢幕檢視");
    // An empty roster has nothing to show full screen.
    expect(render([], {}, [])).not.toContain("全螢幕檢視");
  });

  it("puts the period line and the search above the students' own scrolling box in full screen", () => {
    const html = renderToStaticMarkup(
      <MatrixFullscreen line={<p>line</p>} search={<input aria-label="search" />} boxRef={() => {}}>
        <table />
      </MatrixFullscreen>,
    );
    expect(html).toMatch(/^<p>line<\/p><input aria-label="search"\/><div class="[^"]*fullscreenScroll[^"]*"><table><\/table><\/div>$/);
  });

  it("has an address of its own that drops any agent", () => {
    expect(resultsHref("c", null, "matrix")).toBe("/classes/c?tab=results&view=matrix");
    expect(resultsHref("c", "english", "matrix")).toBe("/classes/c?tab=results&view=matrix");
  });

  it("leads each choice of the selector to its own address", () => {
    expect(scopeHref("c", MATRIX_VALUE)).toBe("/classes/c?tab=results&view=matrix");
    expect(scopeHref("c", "")).toBe("/classes/c?tab=results");
    expect(scopeHref("c", "agt_1")).toBe("/classes/c?tab=results&agent=agt_1");
  });
});

describe("the comparison as a workbook", () => {
  const people = addUp([...["A", "B", "C", "D"].map((id) => student(id)), student("U", null), { ...student("N"), boundSub: null }], new Set(), own, [
    usage("sub-A", "english", 18), usage("sub-B", "english", 6), usage("sub-B", "math", 6), usage("sub-B", "science", 6),
    usage("sub-C", "english", 4), usage("sub-C", "math", 4), usage("sub-C", "science", 4), usage("sub-D", "english", 12), usage("sub-D", "math", 8),
  ]);
  const rows = matrixRows(people, settings, ids);
  const book = (labels = ids, noAgents = false) =>
    readXlsx(
      xlsx(
        classMatrixSheets(
          {
            className: "C", statsFrom: "2026-09-01", statsTo: null, redThreshold: 3, yellowThreshold: 6, countedInputs: ["text", "touch"], exportedAt: "2026-12-13 09:05", noAgents,
            rows, attainment: { ...matrixAttainment(rows, ids), science: { met: 0, of: 0 } },
            agents: ids.map((id, i) => ({ id, label: labels[i], thresholds: id === "english" ? { redThreshold: 10, yellowThreshold: 20 } : { redThreshold: 3, yellowThreshold: 6 }, own: id === "english" })),
          },
          t,
        ),
      ),
    );
  const sheets = book().sheets;

  it("has a count and a status column per agent, blank where the student was not given it or cannot be looked up", () => {
    const table = grid(sheets[0]);
    expect(table[0]).toEqual(["學號", "姓名", "綁定狀態", "english：互動次數", "english：互動狀態", "math：互動次數", "math：互動狀態", "science：互動次數", "science：互動狀態", "達標 Agent 數", "指派 Agent 數"]);
    expect(table[1]).toEqual(["A", "Student A", "已綁定", 18, "已達標", 0, "需要關注", 0, "需要關注", 1, 3]);
    expect(table[4]).toEqual(["D", "Student D", "已綁定", 12, "已達標", 8, "已達標", null, "未指派", 2, 2]);
    expect(table[5]).toEqual(["U", "Student U", "未綁定", null, null, null, null, null, null, null, null]);
    expect(table[6]).toEqual(["N", "Student N", "帳號未知", null, null, null, null, null, null, null, null]);
  });

  it("states the class, period, counted inputs and time, and each agent's thresholds and attainment", () => {
    const about = grid(sheets[1]);
    expect(about).toContainEqual(["班級", "C", null, null, null]);
    expect(about).toContainEqual(["檢視範圍", "比較所有 Agent（矩陣）", null, null, null]);
    expect(about).toContainEqual(["統計期間", "2026-09-01 至 今天", null, null, null]);
    expect(about).toContainEqual(["計入的輸入", "文字輸入（含掃描、平板選項）, 摸機器人", null, null, null]);
    expect(about).toContainEqual(["匯出時間", "2026-12-13 09:05", null, null, null]);
    expect(about.flat()).not.toContain("這個班還沒有指派 agent，沒有用量可看。");
    const header = about.findIndex((row) => row[0] === "Agent");
    expect(about[header]).toEqual(["Agent", "互動警示門檻", "達標人數", "可統計人數", "達標率"]);
    expect(about[header + 1]).toEqual(["english", "需要關注 0–9 次 · 持續觀察 10–19 次 · 已達標 20 次以上 （此 Agent 自訂）", 3, 4, "3/4"]);
    expect(about[header + 2]).toEqual(["math", "需要關注 0–2 次 · 持續觀察 3–5 次 · 已達標 6 次以上 （沿用班級門檻）", 2, 4, "2/4"]);
    // An empty denominator: no count, and a rate that says it cannot be had rather than 0%.
    expect(about[header + 3]).toEqual(["science", expect.stringContaining("（沿用班級門檻）"), null, 0, "無法計算"]);
  });

  it("says when the class has no agent", () => {
    expect(grid(book(ids, true).sheets[1]).flat()).toContain("這個班還沒有指派 agent，沒有用量可看。");
  });

  it("keeps an agent named like a formula from becoming one in its heading", () => {
    const { sheets: guarded, xfs } = readXlsx(xlsx(classMatrixSheets({ className: "C", statsFrom: null, statsTo: null, ...settings, exportedAt: "x", noAgents: false, rows, attainment: {}, agents: [{ id: "english", label: "=HYPERLINK(\"x\")", thresholds: settings, own: false }] }, t)));
    expect(/quotePrefix="1"/.test(xfs[guarded[0].cells.get("D1")!.style])).toBe(true);
    expect(/quotePrefix="1"/.test(xfs[guarded[0].cells.get("A1")!.style])).toBe(false);
  });

  it("names the file as a comparison", () => {
    expect(reportFileName("Section A", "2026-12-13 09:05", t, null, true)).toBe("Section A_互動統計_Agent 比較_2026-12-13.xlsx");
  });
});
