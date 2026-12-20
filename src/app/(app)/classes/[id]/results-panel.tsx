"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Input, Select, Table, Tag } from "antd";
import { MinusCircleOutlined, SearchOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { CLASS_INPUT_KINDS, type ClassInputKind } from "@/lib/class-settings";
import { lightCounts, type Light, type MatrixRow, type ReportRow } from "@/lib/class-report";
import { agentLabels, rangesSummary, statusLabels } from "@/lib/class-status-text";
import { MatrixTable } from "./matrix-table";
import { ResultsDownloadButton } from "./results-download-button";
import { agentThresholdsHref, interactionSettingsHref } from "./class-tabs";
import { StatusTag } from "./status-tag";
import { useSettled } from "./threshold-preview";
import { InfoTip } from "../info-tip";
import styles from "../classes.module.css";

/** An agent the statistics can be narrowed to, as the selector shows it. */
export type ScopeAgent = { id: string; name: string; projectName: string; classWide: boolean; students: number; /** The class set its own thresholds for it. */ own: boolean };

/** What the status filter can keep: one status, or the students who have none (not bound, unknown account, not given the agent). */
export type StatusFilter = "all" | Light | "none";

/** The table of the statistics tab: students by their figures, or every agent side by side. */
export type ResultsView = "table" | "matrix";

/** The selector's value for the comparison; agent ids are `pmpt_...` or `agt_...` and never hold a colon. */
export const MATRIX_VALUE = "view:matrix";

/** Where the selector's value leads: the overview (""), the comparison, or one agent. */
export const scopeHref = (classId: string, value: string) =>
  value === MATRIX_VALUE ? resultsHref(classId, null, "matrix") : resultsHref(classId, value === "" ? null : value);

/** The rows the table shows: matching the search and the status filter. The page alone narrows them; the file keeps every student. */
export function filterRows<R extends Pick<ReportRow, "studentNo" | "name" | "light">>(rows: readonly R[], query: string, status: StatusFilter): R[] {
  return rows.filter((row) => matchesStudent(row, query) && (status === "all" || (status === "none" ? row.light === null : row.light === status)));
}


type Props = {
  classId: string;
  /** Every agent the class's statistics cover, for the selector. */
  agents: ScopeAgent[];
  /** The agent the rows are about, or null for every agent. */
  agentId: string | null;
  /** The comparison of every agent, with its rows and the attainment of each agent; null for the table. */
  matrix?: { rows: MatrixRow[]; attainment: Record<string, { met: number; of: number }> } | null;
  /** The address named an agent the class does not have, so the overview is shown instead. */
  unknownAgent: boolean;
  /** Whether the thresholds are the class's own for this agent; false on the overview. */
  ownThresholds: boolean;
  /** Why there are no figures, or "ok". */
  status: "ok" | "unconfigured" | "unavailable" | "tooLarge" | "rejected";
  /** Nothing has been given to the class or to a student. */
  noAgents: boolean;
  rows: ReportRow[];
  /** The thresholds the lights use: the agent's when the rows are about one. */
  redThreshold: number;
  yellowThreshold: number;
  statsFrom: string | null;
  statsTo: string | null;
  countedInputs: ClassInputKind[];
};


/** What the students of the class did with the agents they were given, from Logs. */
// With no agent assigned the zeros are true, so the figures stay; only the light is withheld.
const hasFigures = (state: ReportRow["state"]) => state === "ready" || state === "noAgents";

export const resultsHref = (classId: string, agentId: string | null, view: ResultsView = "table") =>
  view === "matrix"
    ? `/classes/${classId}?tab=results&view=matrix`
    : `/classes/${classId}?tab=results${agentId === null ? "" : `&agent=${encodeURIComponent(agentId)}`}`;

/** Narrows the rows to a student whose number or name holds what the teacher typed, case and width ignored. */
export function matchesStudent(row: Pick<ReportRow, "studentNo" | "name">, query: string): boolean {
  const fold = (text: string) => text.normalize("NFKC").toLowerCase();
  const wanted = fold(query.trim());
  return wanted === "" || fold(row.studentNo).includes(wanted) || fold(row.name).includes(wanted);
}

export function ResultsPanel({ classId, agents, agentId, matrix = null, unknownAgent, ownThresholds, status, noAgents, rows, redThreshold, yellowThreshold, statsFrom, statsTo, countedInputs }: Props) {
  const { t } = useI18n();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const counts = lightCounts(rows);
  const shown = filterRows(rows, query, statusFilter);
  const overall = agentId === null && matrix === null;
  const shownMatrix = matrix ? filterRows(matrix.rows, query, "all") : [];
  const labels = agentLabels(agents, t);
  const ownCount = agents.filter((agent) => agent.own).length;
  const notAssigned = rows.filter((row) => row.state === "notAssigned").length;
  const shownText = useSettled(t("顯示 {0} 位，共 {1} 位學生", matrix ? [shownMatrix.length, matrix.rows.length] : [shown.length, rows.length]), 600);
  const lightLabel = statusLabels(t);
  const kindLabels: Record<ClassInputKind, string> = {
    text: t("文字輸入（含掃描、平板選項）"),
    next_button: t("Next 按鈕"),
    touch: t("摸機器人"),
    attachment: t("附件"),
  };
  const counted = new Set<ClassInputKind>(countedInputs);
  const period = statsFrom || statsTo ? t("{0} 至 {1}", [statsFrom ?? t("最早"), statsTo ?? t("今天")]) : t("不限期間");
  const problem =
    status === "unconfigured"
      ? t("尚未連接 Logs，這裡不能顯示用量。")
      : status === "unavailable"
        ? t("暫時讀不到 Logs，請稍後重新整理。")
        : status === "tooLarge"
          ? t("這個班涉及的專案太多，無法查詢。")
          : status === "rejected"
            ? t("Logs 拒絕了這次查詢，重新整理也不會改變，請通知管理員。")
            : null;

  return (
    <div className={styles.results} aria-busy={pending}>
      {problem && <Alert type="warning" showIcon title={problem} />}
      {unknownAgent && <Alert type="info" showIcon title={t("這個班級的統計沒有網址裡的 Agent，以下是全部 Agent 的總覽。")} />}
      {status === "ok" && noAgents && <Alert type="info" showIcon title={t("這個班還沒有指派 agent，沒有用量可看。")} description={t("可以在「Agent 指派」分頁指派給全班，或在名單上指派給個別學生。")} />}
      <div className={styles.statsBar}>
      {agents.length > 0 && (
        <div className={styles.statsScope}>
          <label htmlFor="stats-scope" className={styles.scopeLabel}>{t("檢視範圍")}</label>
          <Select
            id="stats-scope"
            className={styles.scopeSelect}
            showSearch={{ optionFilterProp: "label" }}
            value={matrix ? MATRIX_VALUE : (agentId ?? "")}
            loading={pending}
            onChange={(value: string) =>
              startTransition(() => router.push(scopeHref(classId, value)))
            }
            options={[
              { value: "", label: t("全部 Agent（總覽）") },
              { value: MATRIX_VALUE, label: t("比較所有 Agent（矩陣）") },
              ...agents.map((agent) => ({ value: agent.id, label: labels.get(agent.id) ?? agent.name })),
            ]}
            optionRender={(option) => {
              const agent = agents.find((entry) => entry.id === option.value);
              return agent ? (
                <span>
                  {option.label} <span className={styles.meta}>{agent.classWide ? t("全班") : t("{0} 位學生", [agent.students])}</span>
                </span>
              ) : (
                option.label
              );
            }}
          />
        </div>
      )}
      <dl className={`${styles.facts} ${styles.factsRow}`}>
        {/* Short and always in view: a teacher must not read the figures as covering the robot. */}
        <div><dt>{t("統計期間")}</dt><dd>{period} · {t("只計網頁上、有指派的 Agent（機器人尚未計入）")}</dd></div>
        <div>
          <dt>{t("互動警示門檻")}</dt>
          <dd>
            {matrix && `${t("每個 Agent 用自己的門檻，沒有自訂的沿用班級門檻：")} `}
            {rangesSummary(redThreshold, yellowThreshold, t)}
            {agentId !== null && ` ${ownThresholds ? t("（此 Agent 自訂）") : t("（沿用班級門檻）")}`}
            {matrix && ownCount > 0 && ` ${t("（{0} 個 Agent 另有自訂門檻）", [ownCount])}`}
            {overall && ownCount > 0 && ` ${t("（{0} 個 Agent 另有自訂門檻，用於「達標 Agent」）", [ownCount])}`}{" "}
            <Link href={overall ? interactionSettingsHref(classId) : agentThresholdsHref(classId)}>{t("統計設定")}</Link>
          </dd>
        </div>
        {status === "ok" && !noAgents && !matrix && (
          <div>
            <dt>{overall ? t("全班互動概況") : t("這個 Agent 的互動概況")}</dt>
            <dd className={styles.lightSummary}>
              {(["red", "yellow", "green"] as const).map((light) => (
                <StatusTag key={light} light={light}>{t("{0} {1} 位", [lightLabel[light], counts[light]])}</StatusTag>
              ))}
              {!overall && <Tag icon={<MinusCircleOutlined aria-hidden />}>{t("未指派此 agent {0} 位", [notAssigned])}</Tag>}
            </dd>
          </div>
        )}
      </dl>
      </div>
      {status === "ok" && (
        <>
          <div className={styles.tools}>
            <div className={styles.search}>
              <Input allowClear prefix={<SearchOutlined aria-hidden />} placeholder={t("搜尋學號或姓名")} aria-label={t("搜尋學號或姓名")} value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>
            {!matrix && <Select<StatusFilter>
              className={styles.statusFilter}
              aria-label={t("依互動狀態篩選")}
              popupMatchSelectWidth={false}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: "all", label: t("所有狀態") },
                { value: "red", label: lightLabel.red },
                { value: "yellow", label: lightLabel.yellow },
                { value: "green", label: lightLabel.green },
                { value: "none", label: t("沒有狀態（未綁定、帳號未知或未指派）") },
              ]}
            />}
            <ResultsDownloadButton classId={classId} agentId={agentId} view={matrix ? "matrix" : "table"} />
            <span className={styles.toolsNote}>
              <span role="status">{shownText}</span>
              <InfoTip
                label={t("說明：互動統計")}
                texts={[
                  t("只計網頁上的互動，而且只計全班或該學生被指派的 agent。機器人上的互動尚未計入。"),
                  matrix
                    ? t("每格是學生和這個 Agent 的互動次數與狀態，用這個 Agent 的門檻。「未指派」表示學生沒有這個 Agent，不算進最下面的達標率。")
                    : overall
                      ? t("互動狀態看所有 agent 加起來的次數。達標 Agent 是學生被指派的 agent 中，次數達到該 agent 達標次數的個數。")
                      : t("只計這個 agent 的互動。沒有被指派這個 agent 的學生沒有數字。"),
                  matrix ? t("下載的 Excel 包含全部學生，不套用搜尋；最下面的達標率也一律算全班。") : t("下載的 Excel 包含全部學生，不套用搜尋和狀態篩選。"),
                  t("門檻只決定頁面和匯出檔裡顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。"),
                ]}
              />
            </span>
          </div>
          {matrix ? (
            <MatrixTable agents={agents.map((agent) => ({ id: agent.id, label: labels.get(agent.id) ?? agent.name }))} rows={shownMatrix} total={matrix.rows.length} attainment={matrix.attainment} />
          ) : (
          <Table<ReportRow>
            size="middle"
            rowKey="rosterId"
            pagination={shown.length > 50 ? { pageSize: 50, hideOnSinglePage: true } : false}
            dataSource={shown}
            locale={{ emptyText: rows.length === 0 ? t("名單還是空的。") : t("沒有符合的學生。") }}
            scroll={{ x: "max-content" }}
            columns={[
              { title: t("學號"), dataIndex: "studentNo", width: 90 },
              { title: t("姓名"), dataIndex: "name" },
              { title: t("互動次數"), dataIndex: "effective", align: "right", sorter: (a, b) => a.effective - b.effective, render: (value: number, row) => (hasFigures(row.state) ? value : "–") },
              ...CLASS_INPUT_KINDS.map((kind) => ({
                title: counted.has(kind) ? kindLabels[kind] : t("{0}（不計入）", [kindLabels[kind]]),
                key: kind,
                align: "right" as const,
                className: counted.has(kind) ? undefined : styles.notCounted,
                render: (_: unknown, row: ReportRow) => (hasFigures(row.state) ? row.byKind[kind] : "–"),
              })),
              { title: t("對話數"), dataIndex: "conversations", align: "right", render: (value: number, row) => (hasFigures(row.state) ? value : "–") },
              { title: t("平均輪次"), dataIndex: "averageTurns", align: "right", render: (value: number | null, row) => (!hasFigures(row.state) ? "–" : (value ?? t("無"))) },
              { title: t("最後使用"), dataIndex: "lastUsed", render: (value: string | null, row) => (!hasFigures(row.state) ? "–" : (value ?? t("未使用"))) },
              {
                title: t("互動狀態"),
                dataIndex: "light",
                sorter: (a, b) => (a.light ? a.effective : -1) - (b.light ? b.effective : -1),
                render: (light: Light | null, row) =>
                  light ? (
                    <StatusTag light={light}>{lightLabel[light]}</StatusTag>
                  ) : row.state === "unbound" ? (
                    <Tag icon={<MinusCircleOutlined aria-hidden />}>{t("未綁定")}</Tag>
                  ) : row.state === "noAgents" ? (
                    <Tag icon={<MinusCircleOutlined aria-hidden />}>{t("未指派 agent")}</Tag>
                  ) : row.state === "notAssigned" ? (
                    <Tag icon={<MinusCircleOutlined aria-hidden />}>{t("未指派此 agent")}</Tag>
                  ) : (
                    <Tag icon={<MinusCircleOutlined aria-hidden />} title={t("這位學生的綁定沒有保存 Google 帳號 ID，請重置綁定後重新綁定。")}>{t("帳號未知")}</Tag>
                  ),
              },
              ...(overall
                ? [
                    {
                      title: t("達標 Agent"),
                      key: "targets",
                      align: "right" as const,
                      sorter: (a: ReportRow, b: ReportRow) => (a.targets ? a.targets.met / a.targets.of : -1) - (b.targets ? b.targets.met / b.targets.of : -1),
                      render: (_: unknown, row: ReportRow) =>
                        row.targets ? (
                          <>
                            <span aria-hidden>{t("{0}/{1}", [row.targets.met, row.targets.of])}</span>
                            <span className={styles.srOnly}>{t("{0} 個 Agent 達標，共 {1} 個", [row.targets.met, row.targets.of])}</span>
                          </>
                        ) : (
                          <>
                            <span aria-hidden>–</span>
                            <span className={styles.srOnly}>{t("無資料")}</span>
                          </>
                        ),
                    },
                  ]
                : []),
            ]}
          />
          )}
        </>
      )}
    </div>
  );
}
