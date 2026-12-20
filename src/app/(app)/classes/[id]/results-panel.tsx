"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, Input, Select, Table, Tag } from "antd";
import { MinusCircleOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { CLASS_INPUT_KINDS, type ClassInputKind } from "@/lib/class-settings";
import { lightCounts, type Light, type ReportRow } from "@/lib/class-report";
import { rangesSummary, statusLabels } from "@/lib/class-status-text";
import { ResultsDownloadButton } from "./results-download-button";
import { interactionSettingsHref } from "./class-tabs";
import { StatusTag } from "./status-tag";
import styles from "../classes.module.css";

/** An agent the statistics can be narrowed to, as the selector shows it. */
export type ScopeAgent = { id: string; name: string; projectName: string; classWide: boolean; students: number };

type Props = {
  classId: string;
  /** Every agent the class's statistics cover, for the selector. */
  agents: ScopeAgent[];
  /** The agent the rows are about, or null for every agent. */
  agentId: string | null;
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

export const resultsHref = (classId: string, agentId: string | null) =>
  `/classes/${classId}?tab=results${agentId === null ? "" : `&agent=${encodeURIComponent(agentId)}`}`;

/** Narrows the rows to a student whose number or name holds what the teacher typed, case and width ignored. */
export function matchesStudent(row: Pick<ReportRow, "studentNo" | "name">, query: string): boolean {
  const fold = (text: string) => text.normalize("NFKC").toLowerCase();
  const wanted = fold(query.trim());
  return wanted === "" || fold(row.studentNo).includes(wanted) || fold(row.name).includes(wanted);
}

export function ResultsPanel({ classId, agents, agentId, unknownAgent, ownThresholds, status, noAgents, rows, redThreshold, yellowThreshold, statsFrom, statsTo, countedInputs }: Props) {
  const { t } = useI18n();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const counts = lightCounts(rows);
  const shown = rows.filter((row) => matchesStudent(row, query));
  const overall = agentId === null;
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
    <div className={styles.results}>
      {problem && <Alert type="warning" showIcon title={problem} />}
      {unknownAgent && <Alert type="info" showIcon title={t("這個班級的統計沒有網址裡的 Agent，以下是全部 Agent 的總覽。")} />}
      {agents.length > 0 && (
        <div className={styles.scope}>
          <label htmlFor="stats-scope" className={styles.scopeLabel}>{t("檢視範圍")}</label>
          <Select
            id="stats-scope"
            className={styles.scopeSelect}
            showSearch={{ optionFilterProp: "search" }}
            value={agentId ?? ""}
            onChange={(value: string) => router.push(resultsHref(classId, value === "" ? null : value))}
            options={[
              { value: "", label: t("全部 Agent（總覽）"), search: t("全部 Agent（總覽）") },
              ...agents.map((agent) => ({
                value: agent.id,
                search: `${agent.name} ${agent.projectName}`,
                label: (
                  <span>
                    {agent.name} <span className={styles.meta}>{agent.projectName} · {agent.classWide ? t("全班") : t("{0} 位學生", [agent.students])}</span>
                  </span>
                ),
              })),
            ]}
          />
        </div>
      )}
      {status === "ok" && noAgents && <Alert type="info" showIcon title={t("這個班還沒有指派 agent，沒有用量可看。")} description={t("可以在「Agent 指派」分頁指派給全班，或在名單上指派給個別學生。")} />}
      <dl className={styles.facts}>
        <div><dt>{t("統計期間")}</dt><dd>{period}</dd></div>
        <div>
          <dt>{t("互動警示門檻")}</dt>
          <dd>
            {rangesSummary(redThreshold, yellowThreshold, t)}
            {!overall && ` ${ownThresholds ? t("（此 Agent 自訂）") : t("（沿用班級門檻）")}`}{" "}
            <Link href={interactionSettingsHref(classId)}>{t("統計設定")}</Link>
          </dd>
        </div>
        {status === "ok" && !noAgents && (
          <div>
            <dt>{t("全班互動概況")}</dt>
            <dd className={styles.lightSummary}>
              {(["red", "yellow", "green"] as const).map((light) => (
                <StatusTag key={light} light={light}>{t("{0} {1} 位", [lightLabel[light], counts[light]])}</StatusTag>
              ))}
            </dd>
          </div>
        )}
      </dl>
      {status === "ok" && (
        <>
          <p className={styles.note}>{t("只計網頁上的互動，而且只計全班或該學生被指派的 agent。機器人上的互動尚未計入。")}</p>
          <p className={styles.note}>
            {overall
              ? t("互動狀態看所有 agent 加起來的次數。達標 Agent 是學生被指派的 agent 中，次數達到該 agent 達標次數的個數。")
              : t("只計這個 agent 的互動。沒有被指派這個 agent 的學生沒有數字。")}
          </p>
          <p className={styles.note}>{t("門檻只決定頁面和匯出檔裡顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。")}</p>
          <div className={styles.tools}>
            <div className={styles.search}>
              <Input.Search allowClear placeholder={t("搜尋學號或姓名")} aria-label={t("搜尋學號或姓名")} value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>
            <ResultsDownloadButton classId={classId} agentId={agentId} />
          </div>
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
                filters: (["red", "yellow", "green"] as const).map((light) => ({ text: lightLabel[light], value: light })),
                onFilter: (value, row) => row.light === value,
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
                      render: (_: unknown, row: ReportRow) => (row.targets ? t("{0}/{1}", [row.targets.met, row.targets.of]) : "–"),
                    },
                  ]
                : []),
            ]}
          />
        </>
      )}
    </div>
  );
}
