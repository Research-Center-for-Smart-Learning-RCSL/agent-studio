"use client";

import { useState } from "react";
import { Alert, Button, Card } from "antd";
import { useI18n } from "@/lib/i18n-client";
import type { RegistryPreview } from "@/lib/registry-overlay";
import styles from "./admin-panel.module.css";

/** How many names of a list are shown before the rest is folded into a count. */
const LINES = 12;

export function RegistryPreviewCard() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [preview, setPreview] = useState<RegistryPreview | null>(null);

  async function load() {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch("/api/admin/registry-preview", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      setPreview((await response.json()) as RegistryPreview);
    } catch {
      setPreview(null);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const list = (title: string, names: string[]) =>
    names.length > 0 && (
      <div>
        <div>{title}</div>
        <ul style={{ margin: 0, paddingInlineStart: 18 }}>
          {names.slice(0, LINES).map((name, index) => (
            <li key={index}>{name}</li>
          ))}
          {names.length > LINES && <li>{t("還有 {0} 筆", [names.length - LINES])}</li>}
        </ul>
      </div>
    );
  const why = (reason: "revoked" | "inactive") => (reason === "revoked" ? t("已在 Studio 撤銷") : t("專案或組織已停用"));

  return (
    <Card size="small" title={t("平板讀取預覽")} className={styles.card}>
      <p style={{ marginTop: 0 }}>{t("平板目前向登錄表讀取金鑰。這裡列出改由 Studio 回應後，平板拿到的清單會有哪些不同，不顯示金鑰。")}</p>
      <Button loading={busy} onClick={load}>
        {t("產生預覽")}
      </Button>
      {failed && <Alert style={{ marginTop: 12 }} type="error" showIcon title={t("無法讀取登錄表，沒有產生預覽。")} />}
      {preview && (
        <Alert
          style={{ marginTop: 12 }}
          type={preview.dropped.length ? "warning" : "success"}
          showIcon
          title={t("平板會拿到 {0} 筆：{1} 筆是 Studio 還沒有的金鑰，照登錄表原樣提供；{2} 筆與登錄表相同；{3} 筆改用 Studio 較新的金鑰；{4} 筆是登錄表沒有的名稱。", [preview.served, preview.passed, preview.same, preview.newer.length, preview.studioOnly.length])}
          description={
            preview.newer.length || preview.studioOnly.length || preview.dropped.length ? (
              <>
                {list(t("改用 Studio 較新的金鑰"), preview.newer)}
                {list(t("登錄表沒有的名稱，由 Studio 提供"), preview.studioOnly)}
                {list(t("不再提供"), preview.dropped.map((entry) => `${entry.name}（${why(entry.reason)}）`))}
              </>
            ) : undefined
          }
        />
      )}
    </Card>
  );
}
