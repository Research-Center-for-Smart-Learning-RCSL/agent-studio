"use client";

import { useState } from "react";
import { App, Button, Collapse, Pagination, Popconfirm, Tag, Typography } from "antd";
import { formatTaipeiDate } from "@/lib/format-time";
import { useI18n } from "@/lib/i18n-client";
import type { DriftItem, RegistryDrift } from "@/lib/registry-drift";
import { acknowledgeRegistryDriftAction } from "../../actions";
import type { Act } from "./project-keys-tab";
import styles from "./admin-panel.module.css";

type Props = { drift: RegistryDrift; act: Act; onChanged: () => void };

const kinds = {
  unchecked: { label: "尚未驗證", next: "匯入時會向 OpenAI 驗證。", color: "blue" },
  refused: { label: "OpenAI 未確認", next: "重新匯入可以再驗證一次。", color: "red" },
  unknown_project: { label: "專案不在 Studio", next: "匯入後，填寫團隊的組織代號。", color: "orange" },
  not_project_key: { label: "非專案金鑰", next: "請先換成可辨識專案的金鑰。", color: "default" },
} as const;

const PAGE_SIZE = 10;

function ReviewList({ items, known, act, onChanged }: { items: DriftItem[]; known: boolean } & Pick<Props, "act" | "onChanged">) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const current = Math.min(page, Math.max(1, Math.ceil(items.length / PAGE_SIZE)));
  const shown = items.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const mark = async (ids: string[], button: string) => {
    setBusy(button);
    try {
      const r = await act(acknowledgeRegistryDriftAction({ ids, acknowledged: !known }));
      if (r.ok && r.data) {
        message.success(known ? t("已取消已知（{0} 筆）", [r.data.changed]) : t("已標為已知（{0} 筆）", [r.data.changed]));
        onChanged();
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <ul className={styles.reviewList}>
        {shown.map((item) => {
          const kind = kinds[item.kind];
          return (
            <li key={item.id}>
              <div>
                <strong>{item.project || "–"}</strong>
                <div className={styles.reviewMeta}>{item.organization || "–"} · …{item.lastFour}</div>
              </div>
              <div>
                <Tag color={kind.color}>{t(kind.label)}</Tag>
                <div className={styles.reviewMeta}>{t(kind.next)}</div>
              </div>
              <Button disabled={busy !== null} loading={busy === item.id} onClick={() => mark([item.id], item.id)}>
                {known ? t("恢復提醒") : t("標為已知")}
              </Button>
              <details>
                <summary>{t("檢視明細")}</summary>
                <div>{t("指紋")} <code>{item.fingerprint}</code></div>
                <div>{t("Studio 首次發現")} {formatTaipeiDate(item.firstSeenAt, locale)}</div>
                {known && <div>{t("標示者")} {item.acknowledgedBy} {item.acknowledgedAt && formatTaipeiDate(item.acknowledgedAt, locale)}</div>}
              </details>
            </li>
          );
        })}
      </ul>
      <div className={styles.reviewFooter}>
        {!known && shown.length > 1 && (
          <Popconfirm title={t("將本頁 {0} 筆標為已知？", [shown.length])}
            description={t("這些金鑰會停止提醒，平板仍會收到。")}
            okText={t("標為已知")} cancelText={t("取消")}
            onConfirm={() => mark(shown.map((item) => item.id), "page")}>
            <Button disabled={busy !== null} loading={busy === "page"}>{t("將本頁標為已知")}</Button>
          </Popconfirm>
        )}
        {items.length > PAGE_SIZE && <Pagination size="small" current={current} pageSize={PAGE_SIZE} total={items.length} showSizeChanger={false} onChange={setPage} />}
      </div>
    </>
  );
}

export function RegistryDriftCard({ drift, act, onChanged }: Props) {
  const { t } = useI18n();
  return (
    <section className={styles.stack}>
      {drift.pending.length ? (
        <>
          <div>
            <strong>{t("登錄表有 {0} 把 Studio 沒有的金鑰", [drift.pending.length])}</strong>
            <div className={styles.reviewMeta}>{t("平板仍會拿到這些金鑰。標為已知會停止提醒，之後可以恢復。")}</div>
          </div>
          <ReviewList items={drift.pending} known={false} act={act} onChanged={onChanged} />
        </>
      ) : <Typography.Text>{t("目前沒有待處理的登錄表金鑰")}</Typography.Text>}
      {drift.known.length > 0 && <Collapse size="small" items={[{
        key: "known",
        label: t("已知的 {0} 筆", [drift.known.length]),
        children: <ReviewList items={drift.known} known act={act} onChanged={onChanged} />,
      }]} />}
    </section>
  );
}
