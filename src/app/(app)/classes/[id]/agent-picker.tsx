"use client";

import { useState } from "react";
import { Select } from "antd";
import { useI18n } from "@/lib/i18n-client";
import { pickerView, type AgentRow } from "./agent-groups";
import styles from "../classes.module.css";

type Props = { agents: AgentRow[]; value: string | undefined; onChange: (agentId: string | undefined) => void; disabled?: boolean };

/** Organization, then project, then agent: each list holds only what is under the choice before it. */
export function AgentPicker({ agents, value, onChange, disabled = false }: Props) {
  const { t } = useI18n();
  const [organizationId, setOrganizationId] = useState<string | undefined>();
  const [projectId, setProjectId] = useState<string | undefined>();
  const view = pickerView(agents, organizationId, projectId);
  const options = (rows: { id: string; name: string }[]) => rows.map((row) => ({ value: row.id, label: row.name }));
  const choice = view.agents.some((agent) => agent.id === value) ? value : undefined;

  return (
    <div className={styles.picker}>
      <Select
        showSearch
        value={view.organizationId}
        disabled={disabled || view.organizations.length === 0}
        options={options(view.organizations)}
        placeholder={view.organizations.length ? t("選擇組織") : t("沒有可以加入的 Agent")}
        aria-label={t("組織")}
        optionFilterProp="label"
        onChange={(next) => {
          setOrganizationId(next);
          setProjectId(undefined);
          onChange(undefined);
        }}
      />
      <Select
        showSearch
        value={view.projectId}
        disabled={disabled || !view.organizationId}
        options={options(view.projects)}
        placeholder={t("選擇專案")}
        aria-label={t("專案")}
        optionFilterProp="label"
        onChange={(next) => {
          setProjectId(next);
          onChange(undefined);
        }}
      />
      <Select
        showSearch
        value={choice}
        disabled={disabled || !view.projectId}
        options={options(view.agents)}
        placeholder={t("選擇 Agent")}
        aria-label={t("選擇 Agent")}
        optionFilterProp="label"
        onChange={(next) => onChange(next)}
      />
    </div>
  );
}
