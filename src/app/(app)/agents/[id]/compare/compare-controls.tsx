"use client";

import { useRouter } from "next/navigation";
import { Select, Space } from "antd";
import { useI18n } from "@/lib/i18n-client";

export function CompareControls(props: { agentId: string; versions: number[]; a: number | null; b: number | null }) {
  const router = useRouter();
  const { t } = useI18n();
  const options = props.versions.map((v) => ({ value: v, label: `v${v}` }));
  const go = (a: number | null, b: number | null) => router.push(`/agents/${props.agentId}/compare?a=${a ?? ""}&b=${b ?? ""}`);
  return (
    <Space style={{ marginBottom: 16 }} wrap>
      <Select style={{ width: 100 }} aria-label={t("起始版本")} value={props.a} options={options} onChange={(a) => go(a, props.b)} />
      <span aria-hidden="true">→</span>
      <Select style={{ width: 100 }} aria-label={t("目標版本")} value={props.b} options={options} onChange={(b) => go(props.a, b)} />
    </Space>
  );
}
