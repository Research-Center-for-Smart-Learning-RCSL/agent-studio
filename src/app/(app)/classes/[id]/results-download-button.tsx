"use client";

import { useState } from "react";
import { Alert, Button } from "antd";
import { DownloadOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { fetchResults, type ResultsDownload } from "@/lib/results-download";

/**
 * A link first: without script the browser downloads the file itself. With script the file is fetched, so a refusal
 * is told here and the teacher stays on the page.
 */
export function ResultsDownloadButton({ classId, agentId = null, view = "table" }: { classId: string; agentId?: string | null; view?: "table" | "matrix" }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Extract<ResultsDownload, { ok: false }>["reason"] | null>(null);
  const url = `/api/classes/${classId}/results${view === "matrix" ? "?view=matrix" : agentId === null ? "" : `?agent=${encodeURIComponent(agentId)}`}`;
  const messages = {
    signedOut: t("登入已過期，請重新整理頁面並登入後再下載。"),
    blocked: t("瀏覽器拒絕了這次下載，請在這個頁面上按下載鈕。"),
    notFound: t("找不到這個班級，或你已不是這個班的老師。"),
    away: t("目前讀不到 Logs，無法匯出，請稍後再試。"),
    failed: t("下載失敗，請稍後再試。"),
    badAgent: t("這個班級已沒有這個 Agent，請重新整理頁面。"),
  };

  async function download() {
    setBusy(true);
    setFailure(null);
    const result = await fetchResults(url);
    setBusy(false);
    if (!result.ok) return setFailure(result.reason);
    const objectUrl = URL.createObjectURL(result.blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = result.fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  }

  return (
    <>
      <Button
        href={url}
        icon={<DownloadOutlined />}
        loading={busy}
        onClick={(event) => {
          event.preventDefault();
          if (!busy) void download();
        }}
      >
        {view === "matrix" ? t("下載矩陣 Excel") : agentId === null ? t("下載 Excel") : t("下載這個 Agent 的 Excel")}
      </Button>
      {failure && <Alert type="warning" showIcon closable title={messages[failure]} onClose={() => setFailure(null)} style={{ marginTop: 8 }} />}
    </>
  );
}
