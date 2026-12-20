"use client";

import { useState } from "react";
import { App, Button, Popconfirm, Table, Tag } from "antd";
import { useI18n } from "@/lib/i18n-client";
import { useAct } from "../use-act";
import { assignAgentAction, unassignAgentAction } from "./agent-actions";
import { AgentPicker } from "./agent-picker";
import type { AgentRow } from "./agent-groups";
import { InfoTip } from "../info-tip";
import styles from "../classes.module.css";

export type AssignedRow = AgentRow & { problem: "archived" | "unpublished" | "projectInactive" | null };

type Props = { classId: string; archived: boolean; assigned: AssignedRow[]; assignable: AgentRow[] };

function Content({ classId, archived, assigned, assignable }: Props) {
  const { t } = useI18n();
  const act = useAct();
  const { message } = App.useApp();
  const [choice, setChoice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  // An agent that stopped being offered since it was picked (another teacher, a refresh) is not added from a stale choice.
  const offered = assignable.some((agent) => agent.id === choice) ? choice : undefined;

  const problemLabel = (problem: NonNullable<AssignedRow["problem"]>) =>
    ({ archived: t("已封存"), unpublished: t("尚未發布"), projectInactive: t("專案已停用") })[problem];

  const add = async () => {
    // Enter on the select can fire again while the button is loading.
    if (busy || !offered) return;
    setBusy(true);
    try {
      const result = await act(assignAgentAction(classId, offered));
      if (!result.ok) return;
      message.success(result.data?.added ? t("已指派 Agent") : t("這個 Agent 已經指派給班級"));
      setChoice(undefined);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (agentId: string) => {
    setBusy(true);
    try {
      const result = await act(unassignAgentAction(classId, agentId));
      if (result.ok) message.success(t("已取消指派"));
    } finally {
      setBusy(false);
    }
  };


  return (
    <div className={styles.roster}>
      <h2 className={styles.sectionTitle}>
        {t("班級使用的 Agent")}
        <InfoTip
          label={t("說明：班級使用的 Agent")}
          texts={[
            t("這裡指派的是全班都能用的 Agent。要讓不同學生用不同的 Agent，請到「名單」分頁勾選學生後指派；學生能用的是全班的加上自己的。"),
            t("只能選你所在專案中已發布的 Agent。指派之後，即使你之後離開該專案，班級仍然可以使用。"),
          ]}
        />
      </h2>
      <div className={styles.addAgent}>
        <AgentPicker agents={assignable} value={choice} onChange={setChoice} disabled={archived} />
        <Button type="primary" loading={busy} disabled={archived || !offered} onClick={add}>{t("加入")}</Button>
      </div>
      <Table<AssignedRow>
        rowKey="id"
        size="middle"
        pagination={false}
        dataSource={assigned}
        locale={{ emptyText: t("還沒有指派任何 Agent") }}
        scroll={{ x: "max-content" }}
        columns={[
          {
            title: t("Agent"),
            dataIndex: "name",
            render: (name: string, row) => (
              <>
                <div>{name}</div>
                <div className={styles.meta}>{row.organizationName} / {row.projectName}</div>
              </>
            ),
          },
          {
            title: t("狀態"),
            render: (_, row) => (row.problem ? <Tag color="warning">{problemLabel(row.problem)}</Tag> : <Tag color="success">{t("可使用")}</Tag>),
          },
          {
            title: <span className={styles.srOnly}>{t("取消指派")}</span>,
            width: 120,
            render: (_, row) => (
              <Popconfirm title={t("取消指派這個 Agent？")} okText={t("取消指派")} okButtonProps={{ danger: true }} cancelText={t("取消")} onConfirm={() => remove(row.id)}>
                <Button type="link" danger disabled={archived || busy} aria-label={t("取消指派 {0}", [row.name])}>{t("取消指派")}</Button>
              </Popconfirm>
            ),
          },
        ]}
      />
    </div>
  );
}

// Everything that shows a message is a child of <App>, which is why AgentsPanel itself uses no useAct.
export function AgentsPanel(props: Props) {
  return (
    <App component={false}>
      <Content {...props} />
    </App>
  );
}
