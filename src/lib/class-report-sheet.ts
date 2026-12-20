import { CLASS_INPUT_KINDS, type ClassInputKind } from "./class-settings";
import type { MatrixRow, ReportRow, Thresholds } from "./class-report";
import { rangesSummary, statusLabels } from "./class-status-text";
import { titleAsName } from "./logs-export";
import type { XlsxCell, XlsxSheet } from "./xlsx";

type Translate = (key: string, values?: unknown[]) => string;

export type ClassReportInput = {
  className: string;
  statsFrom: string | null;
  statsTo: string | null;
  redThreshold: number;
  yellowThreshold: number;
  countedInputs: readonly ClassInputKind[];
  /**
   * The one agent the rows are about, or null for every agent. The thresholds above are then that agent's; `own` says
   * whether the class set them for it.
   */
  agent: { name: string; projectName: string; own: boolean } | null;
  rows: readonly ReportRow[];
  /** Nothing has been given to the class or to a student, so every figure is a true zero for want of anything to use. */
  noAgents: boolean;
  /** Taipei wall-clock time of the export, "YYYY-MM-DD HH:mm". */
  exportedAt: string;
};

/**
 * The workbook a teacher downloads from the interaction statistics tab: the table the tab shows, and a sheet that says what it
 * covers. A student who cannot be looked up has no figures and no light and is left blank, never 0, because 0 would say
 * the student used nothing when nobody asked.
 */
export function classReportSheets(input: ClassReportInput, t: Translate): XlsxSheet[] {
  const lightLabel = statusLabels(t);
  const kindLabel: Record<ClassInputKind, string> = { text: t("文字輸入（含掃描、平板選項）"), next_button: t("Next 按鈕"), touch: t("摸機器人"), attachment: t("附件") };
  const counted = new Set<ClassInputKind>(input.countedInputs);
  const stateLabel = { ready: t("已綁定"), unbound: t("未綁定"), noAccount: t("帳號未知"), noAgents: t("未指派 agent"), notAssigned: t("未指派此 agent") };
  const overall = input.agent === null;

  const heading: XlsxCell[] = [
    t("學號"),
    t("姓名"),
    t("綁定狀態"),
    t("互動次數"),
    ...CLASS_INPUT_KINDS.map((kind) => (counted.has(kind) ? kindLabel[kind] : t("{0}（不計入）", [kindLabel[kind]]))),
    t("對話數"),
    t("平均輪次"),
    t("最後使用"),
    t("互動狀態"),
    // Two number columns rather than "2/3", which a spreadsheet may read as a date and cannot sort.
    ...(overall ? [t("達標 Agent 數"), t("指派 Agent 數")] : []),
  ];
  const body = input.rows.map((row): XlsxCell[] => {
    const known = row.state === "ready" || row.state === "noAgents";
    return [
      row.studentNo,
      row.name,
      stateLabel[row.state],
      known ? row.effective : null,
      ...CLASS_INPUT_KINDS.map((kind) => (known ? row.byKind[kind] : null)),
      known ? row.conversations : null,
      known ? row.averageTurns : null,
      known ? row.lastUsed : null,
      row.light ? lightLabel[row.light] : null,
      ...(overall ? [row.targets?.met ?? null, row.targets?.of ?? null] : []),
    ];
  });

  const period = input.statsFrom || input.statsTo ? t("{0} 至 {1}", [input.statsFrom ?? t("最早"), input.statsTo ?? t("今天")]) : t("不限期間");
  const countedText = CLASS_INPUT_KINDS.filter((kind) => counted.has(kind)).map((kind) => kindLabel[kind]).join(", ") || t("無");
  const thresholds = rangesSummary(input.redThreshold, input.yellowThreshold, t);
  const about: XlsxCell[][] = [
    [t("班級"), input.className],
    [t("檢視範圍"), input.agent ? t("{0}（{1}）", [input.agent.name, input.agent.projectName]) : t("全部 Agent")],
    [t("統計期間"), period],
    [t("互動警示門檻"), input.agent ? `${thresholds} ${input.agent.own ? t("（此 Agent 自訂）") : t("（沿用班級門檻）")}` : thresholds],
    [t("計入的輸入"), countedText],
    [t("匯出時間"), input.exportedAt],
    [null, null],
    [t("說明"), t("只計網頁上的互動，而且只計全班或該學生被指派的 agent。機器人上的互動尚未計入。")],
    [null, t("未綁定或帳號未知的學生沒有數字，空白不是 0。")],
    ...(overall
      ? [[null, t("互動狀態看所有 agent 加起來的次數。達標 Agent 數是學生被指派的 agent 中，次數達到該 agent 達標次數的個數。")] as XlsxCell[]]
      : [[null, t("只計這個 agent 的互動。沒有被指派這個 agent 的學生沒有數字。")] as XlsxCell[]]),
    [null, t("門檻只決定這份報表和頁面上顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。")],
  ];
  if (input.noAgents) about.push([null, t("這個班還沒有指派 agent，沒有用量可看。")]);

  return [
    { name: t("互動統計"), rows: [heading, ...body], widths: [12, 16, 12, 12, 14, 12, 12, 10, 10, 10, 14, 10, ...(overall ? [12, 12] : [])], headingRows: 1 },
    { name: t("說明"), rows: about, widths: [16, 80] },
  ];
}

export type ClassMatrixInput = Omit<ClassReportInput, "agent" | "rows"> & {
  /** The agents compared, in column order, each with its column text and the thresholds its cells use. */
  agents: { id: string; label: string; thresholds: Thresholds; own: boolean }[];
  rows: readonly MatrixRow[];
  attainment: Record<string, { met: number; of: number }>;
};

/**
 * The comparison as a workbook: one row per student and, for each agent, a count and a status column, as the tab shows
 * them. A student who cannot be looked up is blank in every agent; one who was not given an agent is blank in its count
 * and says so in its status. Attainment per agent is on the second sheet, beside the thresholds each agent uses.
 */
export function classMatrixSheets(input: ClassMatrixInput, t: Translate): XlsxSheet[] {
  const lightLabel = statusLabels(t);
  const kindLabel: Record<ClassInputKind, string> = { text: t("文字輸入（含掃描、平板選項）"), next_button: t("Next 按鈕"), touch: t("摸機器人"), attachment: t("附件") };
  const stateLabel = { ready: t("已綁定"), unbound: t("未綁定"), noAccount: t("帳號未知"), noAgents: t("未指派 agent"), notAssigned: t("未指派此 agent") };

  const heading: XlsxCell[] = [
    t("學號"),
    t("姓名"),
    t("綁定狀態"),
    ...input.agents.flatMap((agent) => [t("{0}：互動次數", [agent.label]), t("{0}：互動狀態", [agent.label])]),
    t("達標 Agent 數"),
    t("指派 Agent 數"),
  ];
  const body = input.rows.map((row): XlsxCell[] => [
    row.studentNo,
    row.name,
    stateLabel[row.state],
    ...input.agents.flatMap((agent): XlsxCell[] => {
      if (!Object.hasOwn(row.cells, agent.id)) return [null, null];
      const cell = row.cells[agent.id];
      return cell === null ? [null, t("未指派")] : [cell.effective, lightLabel[cell.light]];
    }),
    row.targets?.met ?? null,
    row.targets?.of ?? null,
  ]);

  const period = input.statsFrom || input.statsTo ? t("{0} 至 {1}", [input.statsFrom ?? t("最早"), input.statsTo ?? t("今天")]) : t("不限期間");
  const counted = new Set<ClassInputKind>(input.countedInputs);
  const countedText = CLASS_INPUT_KINDS.filter((kind) => counted.has(kind)).map((kind) => kindLabel[kind]).join(", ") || t("無");
  const about: XlsxCell[][] = [
    [t("班級"), input.className],
    [t("檢視範圍"), t("比較所有 Agent（矩陣）")],
    [t("統計期間"), period],
    [t("計入的輸入"), countedText],
    [t("匯出時間"), input.exportedAt],
    [null, null],
    [t("說明"), t("只計網頁上的互動，而且只計全班或該學生被指派的 agent。機器人上的互動尚未計入。")],
    [null, t("每個 Agent 有兩欄：學生和這個 Agent 的互動次數，以及用這個 Agent 的門檻判斷的狀態。「未指派」表示學生沒有這個 Agent，不算進達標率。")],
    [null, t("未綁定或帳號未知的學生沒有數字，空白不是 0。")],
    [null, t("門檻只決定這份報表和頁面上顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。")],
    ...(input.noAgents ? [[null, t("這個班還沒有指派 agent，沒有用量可看。")]] : []),
    [null, null],
    [t("Agent"), t("互動警示門檻"), t("達標人數"), t("可統計人數"), t("達標率")],
    // An empty denominator is unknown, not 0%: the count is left blank and the rate says why.
    ...input.agents.map((agent): XlsxCell[] => {
      const rate = input.attainment[agent.id] ?? { met: 0, of: 0 };
      const thresholds = `${rangesSummary(agent.thresholds.redThreshold, agent.thresholds.yellowThreshold, t)} ${agent.own ? t("（此 Agent 自訂）") : t("（沿用班級門檻）")}`;
      return [agent.label, thresholds, rate.of === 0 ? null : rate.met, rate.of, rate.of === 0 ? t("無法計算") : t("{0}/{1}", [rate.met, rate.of])];
    }),
  ];

  return [
    { name: t("Agent 比較"), rows: [heading, ...body], widths: [12, 16, 12, ...input.agents.flatMap(() => [14, 12]), 12, 12], headingRows: 1 },
    { name: t("說明"), rows: about, widths: [24, 80, 12, 12, 14] },
  ];
}

/** "2026-12-13 09:05" in Taipei, which has no daylight saving. */
export function taipeiMinute(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

/** The file's name: the class, what it is, the agent when it is about one, and the day, made safe for a file system. */
export function reportFileName(className: string, exportedAt: string, t: Translate, agentName: string | null = null, matrix = false): string {
  const base = titleAsName(className, "xlsx") || t("班級");
  const agent = matrix ? `_${t("Agent 比較")}` : agentName === null ? "" : `_${titleAsName(agentName, "xlsx") || "agent"}`;
  return `${base}_${t("互動統計")}${agent}_${exportedAt.slice(0, 10)}.xlsx`;
}
