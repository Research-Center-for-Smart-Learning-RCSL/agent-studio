"use client";

import { useState } from "react";
import { Alert, App, Button, Collapse, Popconfirm, Space, Table, Tag, Tooltip, Typography, type TableColumnsType } from "antd";
import { formatTaipeiDate } from "@/lib/format-time";
import { useI18n } from "@/lib/i18n-client";
import type { DriftItem, DriftKind, RegistryDrift } from "@/lib/registry-drift";
import { acknowledgeRegistryDriftAction } from "../../actions";
import type { Act } from "./project-keys-tab";

type Props = { drift: RegistryDrift | null; act: Act; onChanged: () => void; onOpenImport: () => void };

// The keys the devices are still served from the registry although Studio never took them in. Administrators only.
export function RegistryDriftCard({ drift, act, onChanged, onOpenImport }: Props) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const [busy, setBusy] = useState<string | null>(null);
  if (!drift || (!drift.pending.length && !drift.known.length)) return null;

  const mark = async (ids: string[] | "all", acknowledged: boolean) => {
    setBusy(acknowledged ? `mark:${ids === "all" ? "all" : ids[0]}` : `unmark:${ids === "all" ? "all" : ids[0]}`);
    try {
      const r = await act(acknowledgeRegistryDriftAction({ ids, acknowledged }));
      if (r.ok && r.data) {
        message.success(acknowledged ? t("已標為已知（{0} 筆）", [r.data.changed]) : t("已取消已知（{0} 筆）", [r.data.changed]));
        onChanged();
      }
    } finally {
      setBusy(null);
    }
  };

  const kind = (value: DriftKind) => {
    switch (value) {
      case "not_project_key":
        return (
          <Tooltip title={t("OpenAI 無法從這種金鑰判斷它屬於哪個專案，所以 Studio 無法存入。換成專案金鑰後才能納入。")}>
            <Tag>{t("非專案金鑰")}</Tag>
          </Tooltip>
        );
      case "needs_organization":
        return (
          <Tooltip title={t("Studio 沒有同名的組織。先在「RCSL 登錄表工具」匯入，再為這個團隊填組織 ID。")}>
            <Tag color="orange">{t("Studio 沒有這個組織")}</Tag>
          </Tooltip>
        );
      case "importable":
        return (
          <Tooltip title={t("Studio 有同名的組織，按「從登錄表匯入」會向 OpenAI 驗證並存入。")}>
            <Tag color="blue">{t("可匯入")}</Tag>
          </Tooltip>
        );
    }
  };

  const columns = (known: boolean): TableColumnsType<DriftItem> => [
    { title: t("組織 / 專案"), render: (_, item) => `${item.organization || "-"} / ${item.project || "-"}` },
    {
      title: t("金鑰"),
      render: (_, item) => (
        <Space size={6}>
          <Tag>{`…${item.lastFour}`}</Tag>
          <Typography.Text code>{item.fingerprint}</Typography.Text>
        </Space>
      ),
    },
    { title: t("類型"), render: (_, item) => kind(item.kind) },
    known
      ? { title: t("標示者"), render: (_, item) => `${item.acknowledgedBy ?? "-"} (${item.acknowledgedAt ? formatTaipeiDate(item.acknowledgedAt, locale) : "-"})` }
      : { title: t("Studio 首次發現"), render: (_, item) => formatTaipeiDate(item.firstSeenAt, locale) },
    {
      title: t("操作"),
      render: (_, item) =>
        known ? (
          <Button size="small" loading={busy === `unmark:${item.id}`} onClick={() => mark([item.id], false)}>
            {t("取消已知")}
          </Button>
        ) : (
          <Button size="small" loading={busy === `mark:${item.id}`} onClick={() => mark([item.id], true)}>
            {t("標為已知")}
          </Button>
        ),
    },
  ];

  const table = (items: DriftItem[], known: boolean) => <Table<DriftItem> size="small" rowKey="id" pagination={false} dataSource={items} columns={columns(known)} scroll={{ x: "max-content" }} />;
  const importable = drift.pending.some((item) => item.kind !== "not_project_key");

  return (
    <Space orientation="vertical" size={8} style={{ width: "100%" }}>
      {drift.pending.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t("登錄表有 {0} 把 Studio 沒有的金鑰", [drift.pending.length])}
          description={
            <Space orientation="vertical" size={8} style={{ width: "100%" }}>
              <span>{t("平板仍會拿到這些金鑰，但 Studio 沒有它們的紀錄，也不在金鑰清單裡。可以匯入 Studio，或確認沒問題後標為已知，之後只有新出現的才會提醒。")}</span>
              {table(drift.pending, false)}
              <Space wrap>
                {importable && <Button onClick={onOpenImport}>{t("開啟匯入工具")}</Button>}
                <Popconfirm
                  title={t("將 {0} 筆全部標為已知？", [drift.pending.length])}
                  description={t("標為已知後不再計入提醒。請先確認上面的清單。")}
                  okText={t("標為已知")}
                  cancelText={t("取消")}
                  placement="topLeft"
                  onConfirm={() => mark("all", true)}
                >
                  <Button loading={busy === "mark:all"}>{t("全部標為已知")}</Button>
                </Popconfirm>
              </Space>
            </Space>
          }
        />
      )}
      {drift.known.length > 0 && <Collapse size="small" items={[{ key: "known", label: t("已知的 {0} 筆", [drift.known.length]), children: table(drift.known, true) }]} />}
    </Space>
  );
}
