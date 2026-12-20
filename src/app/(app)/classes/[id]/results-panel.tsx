"use client";

import Link from "next/link";
import { Alert, Table, Tag } from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, ExclamationCircleOutlined, MinusCircleOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { CLASS_INPUT_KINDS, type ClassInputKind } from "@/lib/class-settings";
import { lightCounts, type Light, type ReportRow } from "@/lib/class-report";
import { rangesSummary, statusLabels } from "@/lib/class-status-text";
import { ResultsDownloadButton } from "./results-download-button";
import styles from "../classes.module.css";

type Props = {
  classId: string;
  /** Why there are no figures, or "ok". */
  status: "ok" | "unconfigured" | "unavailable" | "tooLarge" | "rejected";
  /** Nothing has been given to the class or to a student. */
  noAgents: boolean;
  rows: ReportRow[];
  redThreshold: number;
  yellowThreshold: number;
  statsFrom: string | null;
  statsTo: string | null;
  countedInputs: ClassInputKind[];
};

const LIGHT_ICON: Record<Light, React.ReactNode> = {
  red: <CloseCircleOutlined />,
  yellow: <ExclamationCircleOutlined />,
  green: <CheckCircleOutlined />,
};
const LIGHT_COLOR: Record<Light, string> = { red: "error", yellow: "warning", green: "success" };

/** What the students of the class did with the agents they were given, from Logs. */
// With no agent assigned the zeros are true, so the figures stay; only the light is withheld.
const hasFigures = (state: ReportRow["state"]) => state === "ready" || state === "noAgents";

export function ResultsPanel({ classId, status, noAgents, rows, redThreshold, yellowThreshold, statsFrom, statsTo, countedInputs }: Props) {
  const { t } = useI18n();
  const counts = lightCounts(rows);
  const lightLabel = statusLabels(t);
  const kindLabels: Record<ClassInputKind, string> = {
    text: t("打字或說話"),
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
      {status === "ok" && noAgents && <Alert type="info" showIcon title={t("這個班還沒有指派 agent，沒有用量可看。")} description={t("可以在「Agent 指派」分頁指派給全班，或在名單上指派給個別學生。")} />}
      <dl className={styles.facts}>
        <div><dt>{t("統計期間")}</dt><dd>{period}</dd></div>
        <div>
          <dt>{t("互動警示門檻")}</dt>
          <dd>
            {rangesSummary(redThreshold, yellowThreshold, t)}{" "}
            <Link href={`/classes/${classId}?tab=settings#interaction-settings`}>{t("統計設定")}</Link>
          </dd>
        </div>
        {status === "ok" && !noAgents && (
          <div>
            <dt>{t("全班互動概況")}</dt>
            <dd className={styles.lightSummary}>
              {(["red", "yellow", "green"] as const).map((light) => (
                <Tag key={light} icon={LIGHT_ICON[light]} color={LIGHT_COLOR[light]}>{t("{0} {1} 位", [lightLabel[light], counts[light]])}</Tag>
              ))}
            </dd>
          </div>
        )}
      </dl>
      {status === "ok" && (
        <>
          <p className={styles.note}>{t("只計網頁上的互動，而且只計全班或該學生被指派的 agent。機器人上的互動尚未計入。")}</p>
          <div>
            <ResultsDownloadButton classId={classId} />
          </div>
          <Table<ReportRow>
            size="middle"
            rowKey="rosterId"
            pagination={rows.length > 50 ? { pageSize: 50, hideOnSinglePage: true } : false}
            dataSource={rows}
            locale={{ emptyText: t("名單還是空的。") }}
            scroll={{ x: "max-content" }}
            columns={[
              { title: t("學號"), dataIndex: "studentNo", width: 90 },
              { title: t("姓名"), dataIndex: "name" },
              { title: t("有效互動數"), dataIndex: "effective", align: "right", sorter: (a, b) => a.effective - b.effective, render: (value: number, row) => (hasFigures(row.state) ? value : "–") },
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
                    <Tag icon={LIGHT_ICON[light]} color={LIGHT_COLOR[light]}>{lightLabel[light]}</Tag>
                  ) : row.state === "unbound" ? (
                    <Tag icon={<MinusCircleOutlined />}>{t("未綁定")}</Tag>
                  ) : row.state === "noAgents" ? (
                    <Tag icon={<MinusCircleOutlined />}>{t("未指派 agent")}</Tag>
                  ) : (
                    <Tag icon={<MinusCircleOutlined />} title={t("這位學生的綁定沒有保存 Google 帳號 ID，請重置綁定後重新綁定。")}>{t("帳號未知")}</Tag>
                  ),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
