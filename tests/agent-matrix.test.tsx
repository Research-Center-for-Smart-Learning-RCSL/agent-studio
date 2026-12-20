import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { matrixAttainment, matrixRows, reportRows, type ReportSettings } from "../src/lib/class-report";
import { classMatrixSheets, reportFileName } from "../src/lib/class-report-sheet";
import { addUp, type UsageItem } from "../src/lib/class-usage-rules";
import { xlsx } from "../src/lib/xlsx";
import { grid, readXlsx } from "./support/read-xlsx";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { ResultsPanel, resultsHref } = await import("../src/app/(app)/classes/[id]/results-panel");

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
  const render = (rows = matrixRows(counts, settings, ids), attainment = matrixAttainment(rows, ids)) =>
    renderToStaticMarkup(
      <ResultsPanel classId="c" agents={agents} agentId={null} matrix={{ rows, attainment }} unknownAgent={false} ownThresholds={false} status="ok" noAgents={false}
        rows={reportRows(counts, settings)} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
    );

  it("heads each column by its agent, telling apart two that read the same, and keeps the student in view", () => {
    const html = render();
    expect(html).toContain("English（Lang）");
    expect(html).toContain("Quiz（STEM） math");
    expect(html).toContain("Quiz（STEM） science");
    expect(html).toMatch(/ant-table-cell-fix-start[^>]*>學號|學號[\s\S]*?ant-table-cell-fix/);
  });

  it("says each cell's status in words, the rate per agent, and unknown for an empty one", () => {
    const html = render();
    expect(html).toContain(" 已達標</span>");
    expect(html).toContain("未指派");
    expect(html).toContain("達標率");
    expect(html).toContain("1 位達標，共 3 位");
    const empty = render(matrixRows(addUp([student("U", null)], all, new Map(), []), settings, ids));
    expect(empty).toContain("無法計算");
  });

  it("downloads the comparison, and leaves out the status filter and the overview's summary", () => {
    const html = render();
    expect(html).toContain('href="/api/classes/c/results?view=matrix"');
    expect(html).toContain("下載矩陣 Excel");
    expect(html).not.toContain("依互動狀態篩選");
    expect(html).not.toContain("全班互動概況");
    expect(html).toContain("每個 Agent 用自己的門檻");
    expect(html).toContain("（1 個 Agent 另有自訂門檻）");
  });

  it("has an address of its own that drops any agent", () => {
    expect(resultsHref("c", null, "matrix")).toBe("/classes/c?tab=results&view=matrix");
    expect(resultsHref("c", "english", "matrix")).toBe("/classes/c?tab=results&view=matrix");
  });
});

describe("the comparison as a workbook", () => {
  const rows = matrixRows(counts, settings, ids);
  const sheets = readXlsx(
    xlsx(
      classMatrixSheets(
        {
          className: "C", statsFrom: null, statsTo: null, ...settings, exportedAt: "2026-12-13 09:05", rows, attainment: { ...matrixAttainment(rows, ids), science: { met: 0, of: 0 } },
          agents: ids.map((id) => ({ id, label: id, thresholds: { redThreshold: 3, yellowThreshold: 6 }, own: id === "english" })),
        },
        t,
      ),
    ),
  ).sheets;

  it("has a count and a status column per agent, blank where the student was not given it", () => {
    const table = grid(sheets[0]);
    expect(table[0]).toEqual(["學號", "姓名", "綁定狀態", "english：互動次數", "english：互動狀態", "math：互動次數", "math：互動狀態", "science：互動次數", "science：互動狀態", "達標 Agent 數", "指派 Agent 數"]);
    expect(table[1]).toEqual(["A", "Student A", "已綁定", 18, "已達標", 0, "需要關注", 0, "需要關注", 1, 3]);
    expect(table[4]).toEqual(["D", "Student D", "已綁定", 12, "已達標", 8, "已達標", null, "未指派", 2, 2]);
  });

  it("lists each agent's thresholds and attainment, with an empty denominator left blank", () => {
    const about = grid(sheets[1]);
    expect(about).toContainEqual(["檢視範圍", "比較所有 Agent（矩陣）", null, null]);
    const header = about.findIndex((row) => row[0] === "Agent");
    expect(about[header]).toEqual(["Agent", "互動警示門檻", "達標人數", "可統計人數"]);
    expect(about[header + 1][0]).toBe("english");
    expect(about[header + 1][1]).toContain("（此 Agent 自訂）");
    expect(about[header + 1].slice(2)).toEqual([3, 4]);
    expect(about[header + 3]).toEqual(["science", expect.stringContaining("（沿用班級門檻）"), null, 0]);
  });

  it("names the file as a comparison", () => {
    expect(reportFileName("Section A", "2026-12-13 09:05", t, null, true)).toBe("Section A_互動統計_Agent 比較_2026-12-13.xlsx");
  });
});
