"use client";

import { useState } from "react";
import { Alert, Button, Typography } from "antd";
import { useI18n } from "@/lib/i18n-client";
import type { RegistryPreview } from "@/lib/registry-overlay";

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
      <div style={{ marginTop: 6 }}>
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
    <section>
      <Typography.Text strong>{t("平板讀取預覽")}</Typography.Text>
      <p style={{ margin: "4px 0 8px" }}>{t("平板目前向登錄表讀取金鑰。這裡列出改由 Studio 回應後，平板拿到的清單會有哪些不同，不顯示金鑰。")}</p>
      <Button loading={busy} onClick={load}>
        {t("產生預覽")}
      </Button>
      {failed && <Alert style={{ marginTop: 12 }} type="error" showIcon title={t("無法讀取登錄表，沒有產生預覽。")} />}
      {preview && (
        <Alert
          style={{ marginTop: 12 }}
          type={preview.dropped.length ? "warning" : "success"}
          showIcon
          title={t("改由 Studio 回應後，平板會拿到 {0} 筆", [preview.served])}
          description={
            <>
              {preview.same > 0 && <div>{t("{0} 筆與登錄表相同", [preview.same])}</div>}
              {preview.passed > 0 && <div>{t("{0} 筆是 Studio 還沒有的金鑰，維持登錄表原樣", [preview.passed])}</div>}
              {list(t("{0} 筆改用 Studio 較新的金鑰", [preview.newer.length]), preview.newer)}
              {list(t("{0} 筆登錄表沒有的名稱，由 Studio 提供", [preview.studioOnly.length]), preview.studioOnly)}
              {list(t("{0} 筆不再提供", [preview.dropped.length]), preview.dropped.map((entry) => `${entry.name}（${why(entry.reason)}）`))}
            </>
          }
        />
      )}
    </section>
  );
}
