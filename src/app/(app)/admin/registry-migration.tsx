"use client";

import { useState } from "react";
import { Alert, Button, Card, Input, Popconfirm, Space, Table, Typography } from "antd";
import { useI18n } from "@/lib/i18n-client";
import type { ImportReport, TeamPlan } from "@/lib/project-key-rows";
import { importRegistryKeysAction } from "../../actions";
import styles from "./admin-panel.module.css";
import type { Act } from "./project-keys-tab";
import { RegistryPreviewCard } from "./registry-preview-card";

/** How many problems of an import are listed before the rest is folded into a count. */
const PROBLEM_LINES = 12;

const ORGANIZATION_ID = /^org-[A-Za-z0-9]+$/;

// The tools for moving the registry's keys into Studio, kept out of the way of the daily work on the keys table.
export function RegistryMigration({ act, onChanged }: { act: Act; onChanged: () => void }) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  // What the administrator typed for the teams of the last import: an organization id per team, a project name per project.
  const [organizationIds, setOrganizationIds] = useState<Record<string, string>>({});
  const [projectNames, setProjectNames] = useState<Record<string, string>>({});

  const reason = (code: ImportReport["problems"][number]["reason"]) => {
    switch (code) {
      case "not_project_key":
        return t("不是專案金鑰");
      case "unknown_project":
        return t("Studio 沒有這把金鑰所屬的專案");
      case "refused":
        return t("OpenAI 拒絕這把金鑰");
      case "organization_mismatch":
        return t("組織代號與這把金鑰不符");
      case "conflict":
        return t("所屬組織或專案已停用，或專案已在另一個組織");
    }
  };

  const importKeys = async (adoption?: { organizations: Record<string, string>; names: Record<string, string> }) => {
    setBusy(true);
    try {
      const r = await act(importRegistryKeysAction(adoption));
      if (r.ok && r.data) {
        const teams = r.data.teams;
        setReport(r.data);
        // A team that was refused keeps what was typed, so the id can be corrected; a suggestion fills the rest.
        setOrganizationIds((previous) => Object.fromEntries(teams.map((team) => [team.registryOrganization, previous[team.registryOrganization] ?? team.organizationId ?? ""])));
        onChanged();
      }
    } finally {
      setBusy(false);
    }
  };

  const teamsToBringIn = (report?.teams ?? []).filter((team) => ORGANIZATION_ID.test((organizationIds[team.registryOrganization] ?? "").trim()));
  const bringInTeams = () =>
    importKeys({
      organizations: Object.fromEntries(teamsToBringIn.map((team) => [team.registryOrganization, organizationIds[team.registryOrganization].trim()])),
      names: Object.fromEntries(teamsToBringIn.flatMap((team) => team.projects.filter((p) => projectNames[p.projectId]?.trim()).map((p) => [p.projectId, projectNames[p.projectId].trim()]))),
    });

  return (
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      <Typography.Paragraph type="secondary" className={styles.formHint}>
        {t("平板向 Studio 讀取金鑰，新增的金鑰不必再登錄在 RCSL。「狀態」欄顯示 RCSL 登錄表是否登記了同一把金鑰，只供對照。")}
      </Typography.Paragraph>
      <div>
        <Popconfirm
          title={t("從登錄表匯入金鑰？")}
          description={t("會逐一向 OpenAI 驗證登錄表的金鑰，約需一分鐘，只有 OpenAI 確認的才會存入。")}
          okText={t("匯入")}
          cancelText={t("取消")}
          placement="bottomLeft"
          onConfirm={() => importKeys()}
        >
          <Button loading={busy}>{t("從登錄表匯入")}</Button>
        </Popconfirm>
      </div>
      {report && (
        <Alert
          type={report.problems.length ? "warning" : "success"}
          showIcon
          closable={{ onClose: () => setReport(null) }}
          title={t("已匯入 {0} 把，已存在 {1} 把，{2} 把未匯入。", [report.imported, report.present, report.problems.length])}
          description={
            report.problems.length || report.revoked || report.adopted.projects || report.adopted.organizations ? (
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {(report.adopted.projects > 0 || report.adopted.organizations > 0) && <li>{t("已建立 {0} 個組織、{1} 個專案。", [report.adopted.organizations, report.adopted.projects])}</li>}
                {report.revoked > 0 && <li>{t("已略過 {0} 把先前在 Studio 撤銷的金鑰，匯入不會把它們帶回來。", [report.revoked])}</li>}
                {report.problems.slice(0, PROBLEM_LINES).map((problem, index) => (
                  <li key={index}>{`${problem.organization} / ${problem.project}：${reason(problem.reason)}`}</li>
                ))}
                {report.problems.length > PROBLEM_LINES && <li>{t("還有 {0} 筆", [report.problems.length - PROBLEM_LINES])}</li>}
              </ul>
            ) : undefined
          }
        />
      )}
      {report && report.teams.length > 0 && (
        <Card size="small" title={t("納入 Studio 還沒有的團隊")} className={styles.card}>
          <Typography.Paragraph type="secondary" className={styles.formHint}>
            {t("OpenAI 不會從金鑰透露組織代號。請到 OpenAI 後台的 Settings → Organization → General 複製 org-…，貼在對應的團隊。只有填了代號的團隊會納入；代號會逐一用這個團隊的金鑰核對，不符就不會建立任何東西。專案名稱建立後無法在 Studio 修改，先用登錄表的標籤，可展開團隊修改。")}
          </Typography.Paragraph>
          <Table<TeamPlan>
            size="small"
            rowKey="registryOrganization"
            pagination={false}
            dataSource={report.teams}
            scroll={{ x: "max-content" }}
            expandable={{
              expandedRowRender: (team) => (
                <Space orientation="vertical" size={6}>
                  {team.projects.map((project) => (
                    <Space key={project.projectId} size={8} wrap>
                      <Input
                        aria-label={t("專案名稱")}
                        style={{ width: 360 }}
                        maxLength={150}
                        value={projectNames[project.projectId] ?? project.name}
                        onChange={(event) => setProjectNames((previous) => ({ ...previous, [project.projectId]: event.target.value }))}
                      />
                      <Typography.Text type="secondary">{t("{0} 把金鑰", [project.keys])}</Typography.Text>
                    </Space>
                  ))}
                </Space>
              ),
            }}
            columns={[
              { title: t("團隊（登錄表標籤）"), dataIndex: "registryOrganization" },
              { title: t("專案與金鑰"), render: (_, team) => t("{0} 個專案、{1} 把金鑰", [team.projects.length, team.projects.reduce((sum, project) => sum + project.keys, 0)]) },
              {
                title: t("組織代號"),
                render: (_, team) => {
                  const value = organizationIds[team.registryOrganization] ?? "";
                  return (
                    <Input
                      aria-label={t("組織代號")}
                      placeholder="org-…"
                      style={{ width: 300 }}
                      spellCheck={false}
                      autoComplete="off"
                      maxLength={100}
                      status={value.trim() && !ORGANIZATION_ID.test(value.trim()) ? "error" : undefined}
                      value={value}
                      onChange={(event) => setOrganizationIds((previous) => ({ ...previous, [team.registryOrganization]: event.target.value }))}
                    />
                  );
                },
              },
            ]}
          />
          <Popconfirm
            title={t("納入 {0} 個團隊？", [teamsToBringIn.length])}
            description={t("會建立組織與專案並存入金鑰。專案名稱建立後無法在 Studio 修改。")}
            okText={t("納入")}
            cancelText={t("取消")}
            placement="topLeft"
            disabled={!teamsToBringIn.length}
            onConfirm={bringInTeams}
          >
            <Button type="primary" style={{ marginTop: 12 }} disabled={!teamsToBringIn.length} loading={busy}>{t("納入已填代號的團隊")}</Button>
          </Popconfirm>
        </Card>
      )}
      <RegistryPreviewCard />
    </Space>
  );
}
