import { describe, expect, it } from "vitest";
import { reportRows, type StudentCounts } from "../src/lib/class-report";
import { classReportSheets, reportFileName, taipeiMinute, type ClassReportInput } from "../src/lib/class-report-sheet";
import { translate } from "../src/lib/i18n";
import { xlsx } from "../src/lib/xlsx";
import { grid, readXlsx } from "./support/read-xlsx";

const zh = (key: string, values?: unknown[]) => translate("zh-Hant", key, values);
const en = (key: string, values?: unknown[]) => translate("en", key, values);

const student = (over: Partial<StudentCounts> = {}): StudentCounts => ({
  rosterId: "r1", studentNo: "41200001", name: "王小明", state: "ready", byKind: { text: 4, next_button: 2, touch: 1, attachment: 0 }, conversations: 2, lastUsed: "2026-12-02", byAgent: { agt_1: { byKind: { text: 4, next_button: 2, touch: 1, attachment: 0 }, conversations: 2, lastUsed: "2026-12-02" } }, ...over,
});
const zero = { text: 0, next_button: 0, touch: 0, attachment: 0 };

function input(students: StudentCounts[], over: Partial<ClassReportInput> = {}): ClassReportInput {
  const settings = { countedInputs: ["text", "next_button", "touch", "attachment"] as const, redThreshold: 3, yellowThreshold: 6 };
  return { className: "Section A", statsFrom: "2026-09-14", statsTo: "2027-01-15", ...settings, agent: null, rows: reportRows(students, settings), noAgents: false, exportedAt: "2026-12-13 09:05", ...over };
}
const read = (i: ClassReportInput, t = zh) => readXlsx(xlsx(classReportSheets(i, t))).sheets;

describe("the results workbook", () => {
  it("has the table and a sheet that says what it covers", () => {
    expect(read(input([student()])).map((s) => s.name)).toEqual(["互動統計", "說明"]);
  });

  it("lists each student with the figures the tab shows", () => {
    const rows = grid(read(input([student()]))[0]);
    expect(rows[0]).toEqual(["學號", "姓名", "綁定狀態", "互動次數", "文字輸入（含掃描、平板選項）", "Next 按鈕", "摸機器人", "附件", "對話數", "平均輪次", "最後使用", "互動狀態", "達標 Agent 數", "指派 Agent 數"]);
    expect(rows[1]).toEqual(["41200001", "王小明", "已綁定", 7, 4, 2, 1, 0, 2, 3.5, "2026-12-02", "已達標", 1, 1]);
  });

  it("keeps a student number as text, so leading zeros are not lost", () => {
    const [sheet] = read(input([student({ studentNo: "00412" })]));
    expect(sheet.cells.get("A2")).toMatchObject({ type: "string", value: "00412" });
  });

  it("leaves a student who cannot be looked up blank, listed and marked, with no zero and no light", () => {
    const rows = grid(read(input([student({ rosterId: "u", studentNo: "2", name: "未綁", state: "unbound", byKind: zero, conversations: 0, lastUsed: null }), student({ rosterId: "n", studentNo: "3", name: "無帳號", state: "noAccount", byKind: zero, conversations: 0, lastUsed: null }), student({ rosterId: "z", studentNo: "4", name: "真零", byKind: zero, conversations: 0, lastUsed: null, byAgent: { agt_1: { byKind: zero, conversations: 0, lastUsed: null } } })]))[0]);
    expect(rows[1]).toEqual(["2", "未綁", "未綁定", null, null, null, null, null, null, null, null, null, null, null]);
    expect(rows[2]).toEqual(["3", "無帳號", "帳號未知", null, null, null, null, null, null, null, null, null, null, null]);
    // A student who was looked up and did nothing really has zeros, and a red light.
    expect(rows[3]).toEqual(["4", "真零", "已綁定", 0, 0, 0, 0, 0, 0, null, null, "需要關注", 0, 1]);
  });

  it("totals only the kinds the class counts and says which are not counted in the headings", () => {
    const i = input([student()], { countedInputs: ["text", "touch"], rows: reportRows([student()], { countedInputs: ["text", "touch"], redThreshold: 3, yellowThreshold: 6 }) });
    const rows = grid(read(i)[0]);
    expect(rows[0].slice(4, 8)).toEqual(["文字輸入（含掃描、平板選項）", "Next 按鈕（不計入）", "摸機器人", "附件（不計入）"]);
    expect(rows[1].slice(3, 8)).toEqual([5, 4, 2, 1, 0]);
  });

  it("lists every student, in the order given, however many", () => {
    const many = Array.from({ length: 300 }, (_, i) => student({ rosterId: `r${i}`, studentNo: String(i + 1), name: `S${i + 1}` }));
    const rows = grid(read(input(many))[0]);
    expect(rows).toHaveLength(301);
    expect(rows.slice(1).map((r) => r[0])).toEqual(many.map((s) => s.studentNo));
  });

  it("writes a name that looks like a formula as text, never as a formula", () => {
    const [sheet] = read(input([student({ name: "=HYPERLINK(\"http://x\",\"y\")", studentNo: "+1" })]));
    expect(sheet.xml).not.toContain("<f");
    expect(sheet.cells.get("B2")).toMatchObject({ type: "string", formula: false, style: 1 });
    expect(sheet.cells.get("A2")).toMatchObject({ type: "string", formula: false, style: 1 });
  });

  it("describes the class on the second sheet", () => {
    const about = grid(read(input([student()]))[1]);
    expect(about).toContainEqual(["班級", "Section A"]);
    expect(about).toContainEqual(["統計期間", "2026-09-14 至 2027-01-15"]);
    expect(about).toContainEqual(["互動警示門檻", "需要關注 0–2 次 · 持續觀察 3–5 次 · 已達標 6 次以上"]);
    expect(JSON.stringify(about)).toContain("不會發送任何通知");
    expect(about).toContainEqual(["計入的輸入", "文字輸入（含掃描、平板選項）, Next 按鈕, 摸機器人, 附件"]);
    expect(about).toContainEqual(["匯出時間", "2026-12-13 09:05"]);
    expect(JSON.stringify(about)).toContain("機器人上的互動尚未計入");
    expect(JSON.stringify(about)).toContain("空白不是 0");
  });

  it("says when nothing has been given to the class, only then", () => {
    expect(JSON.stringify(grid(read(input([student()], { noAgents: true }))[1]))).toContain("還沒有指派 agent");
    expect(JSON.stringify(grid(read(input([student()]))[1]))).not.toContain("還沒有指派 agent");
  });

  it("names an open period and no counted kind", () => {
    const about = grid(read(input([student()], { statsFrom: null, statsTo: null, countedInputs: [] }))[1]);
    expect(about).toContainEqual(["統計期間", "不限期間"]);
    expect(about).toContainEqual(["計入的輸入", "無"]);
    expect(grid(read(input([student()], { statsFrom: "2026-09-14", statsTo: null }))[1])).toContainEqual(["統計期間", "2026-09-14 至 今天"]);
  });

  it("is in the person's language", () => {
    const [table, about] = read(input([student()]), en);
    expect(grid(table)[0][0]).toBe(en("學號"));
    expect(grid(table)[1][11]).toBe(en("已達標"));
    expect(grid(about)[0][0]).toBe(en("班級"));
    expect(en("學號")).not.toBe("學號");
  });
});

describe("the time and the name of the file", () => {
  it("writes the time in Taipei", () => {
    expect(taipeiMinute(new Date("2026-12-13T01:05:00Z"))).toBe("2026-12-13 09:05");
    expect(taipeiMinute(new Date("2026-12-13T16:30:00Z"))).toBe("2026-12-14 00:30");
    expect(taipeiMinute(new Date("2026-12-31T16:00:00Z"))).toBe("2027-01-01 00:00");
  });

  it("names the file by the class, made safe, and the day", () => {
    expect(reportFileName("通識英文 A 班", "2026-12-13 09:05", zh)).toBe("通識英文 A 班_互動統計_2026-12-13.xlsx");
    expect(reportFileName('a/b\\c:d*e?"f<g>h|i', "2026-12-13 09:05", zh)).not.toMatch(/[\\/:*?"<>|]/);
    expect(reportFileName("...", "2026-12-13 09:05", zh)).toBe("班級_互動統計_2026-12-13.xlsx");
    expect(reportFileName("Class.xlsx", "2026-12-13 09:05", en)).toBe(`Class_${en("互動統計")}_2026-12-13.xlsx`);
  });
});

describe("the thresholds in the workbook", () => {
  const about = (red: number, yellow: number) => grid(read(input([student()], { redThreshold: red, yellowThreshold: yellow }))[1]);

  it("says which status a pair of thresholds disables", () => {
    expect(about(0, 6)).toContainEqual(["互動警示門檻", "需要關注 此狀態停用 · 持續觀察 0–5 次 · 已達標 6 次以上"]);
    expect(about(3, 3)).toContainEqual(["互動警示門檻", "需要關注 0–2 次 · 持續觀察 此狀態停用 · 已達標 3 次以上"]);
  });

  it("gives the unit in English too, so a range is not a bare pair of numbers", () => {
    const rows = grid(read(input([student()]), en)[1]);
    expect(rows).toContainEqual([en("互動警示門檻"), "Needs attention: 0–2 interactions · Keep watching: 3–5 interactions · Target met: 6 or more interactions"]);
  });
});
