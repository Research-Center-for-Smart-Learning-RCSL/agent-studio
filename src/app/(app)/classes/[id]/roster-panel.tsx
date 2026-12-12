"use client";

import { useMemo, useRef, useState, type Key } from "react";
import type { SelectProps } from "antd";
import { Alert, App, Button, Dropdown, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Tooltip } from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, DownloadOutlined, FileExcelOutlined, FileTextOutlined, LinkOutlined, MinusCircleOutlined, PlusOutlined, UploadOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import type { PlanCounts, PlannedRow } from "@/lib/roster-import";
import type { IssuedInvite } from "@/lib/class-invites";
import { inviteCsv, rosterCsv } from "@/lib/roster-csv";
import type { RosterStudent } from "@/lib/roster";
import { useAct } from "../use-act";
import { assignStudentAgentsAction, unassignStudentAgentsAction } from "./agent-actions";
import { groupAgents, type AgentRow } from "./agent-groups";
import { addStudentAction, importRosterAction, issueInvitesAction, previewRosterAction, removeStudentAction, resetBindingsAction } from "./roster-actions";
import styles from "../classes.module.css";

export type StudentAgentRow = { rosterId: string; agentId: string; name: string; problem: "archived" | "unpublished" | "projectInactive" | null };

type Props = {
  classId: string;
  students: RosterStudent[];
  /** The agents given to single students (not the whole class), for the column and for what can be taken away. */
  studentAgents: StudentAgentRow[];
  /** What the person may give to a student: the agents of the class's own picker. */
  assignable: AgentRow[];
  /** An archived class refuses every change, so the buttons that make one are off. */
  archived?: boolean;
};

// Mounted only while open, so every opening starts empty.
function PasteModal({ classId, onClose }: { classId: string; onClose: () => void }) {
  const { t } = useI18n();
  const act = useAct();
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<{ plan: PlannedRow[]; counts: PlanCounts } | null>(null);
  const [busy, setBusy] = useState(false);
  // Counts the edits and previews, so a preview that comes back after the text changed is thrown away.
  const generation = useRef(0);

  const check = async () => {
    const mine = ++generation.current;
    setBusy(true);
    try {
      // Nothing changes on the server, so the page does not need to be refreshed.
      const result = await act(previewRosterAction(classId, text), { refresh: false });
      if (result.ok && result.data && mine === generation.current) setPreview(result.data);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await act(importRosterAction(classId, text), { ok: t("已更新名單") });
      if (result.ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  const counts = preview?.counts;
  const canImport = !!counts && counts.error === 0 && counts.add + counts.rename > 0;
  const statusText = (row: PlannedRow) =>
    row.action === "add" ? t("新增") : row.action === "rename" ? t("更新姓名（原：{0}）", [row.previousName]) : row.action === "same" ? t("沒有變更") : t(row.reason!);

  return (
    <Modal
      open
      width={720}
      title={t("從試算表匯入名單")}
      onCancel={onClose}
      destroyOnHidden
      footer={[
        <Button key="cancel" onClick={onClose}>{t("取消")}</Button>,
        <Button key="check" loading={busy} disabled={!text.trim()} onClick={check}>{t("預覽")}</Button>,
        <Button key="ok" type="primary" loading={busy} disabled={!canImport} onClick={confirm}>{t("確認匯入")}</Button>,
      ]}
    >
      <p className={styles.hint}>{t("每列一位學生：學號、姓名，以 Tab（從試算表複製）或逗號分隔。第一列若是欄位名稱會自動略過。學號已在名單中時只更新姓名，不影響綁定。")}</p>
      <Input.TextArea
        rows={8}
        value={text}
        // While a request is out, the text it was sent with must not change under it.
        disabled={busy}
        placeholder={`${t("學號")}\t${t("姓名")}`}
        onChange={(event) => {
          generation.current++;
          setText(event.target.value);
          // What was shown no longer matches what is typed, and importing it must not be possible.
          setPreview(null);
        }}
      />
      {counts && (
        <div className={styles.previewBlock}>
          <Alert
            type={counts.error ? "error" : "info"}
            showIcon
            title={t("新增 {0}、更新姓名 {1}、沒有變更 {2}、有錯誤 {3}", [counts.add, counts.rename, counts.same, counts.error])}
          />
          <Table
            size="small"
            rowKey="line"
            pagination={false}
            scroll={{ x: "max-content", y: 260 }}
            dataSource={preview.plan}
            rowClassName={(row) => (row.action === "error" ? styles.errorRow : "")}
            columns={[
              { title: t("列"), dataIndex: "line", width: 60 },
              { title: t("學號"), dataIndex: "studentNo", width: 140, render: (value: string) => value || "-" },
              { title: t("姓名"), dataIndex: "name", render: (value: string) => value || "-" },
              { title: t("結果"), render: (_, row) => <span>{row.action === "error" && <CloseCircleOutlined />} {statusText(row)}</span> },
            ]}
          />
        </div>
      )}
    </Modal>
  );
}

function AddModal({ classId, onClose }: { classId: string; onClose: () => void }) {
  const { t } = useI18n();
  const act = useAct();
  const [form] = Form.useForm<{ studentNo: string; name: string }>();
  const [busy, setBusy] = useState(false);
  const submit = async (values: { studentNo: string; name: string }) => {
    // Enter in a field submits the form again even while the button is loading.
    if (busy) return;
    setBusy(true);
    try {
      const result = await act(addStudentAction(classId, values.studentNo, values.name), { ok: t("已新增學生") });
      if (result.ok) onClose();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open title={t("新增學生")} okText={t("新增")} cancelText={t("取消")} confirmLoading={busy} onOk={() => form.submit()} onCancel={onClose} destroyOnHidden>
      <Form form={form} layout="vertical" onFinish={submit}>
        <Form.Item name="studentNo" label={t("學號")} rules={[{ required: true, whitespace: true, message: t("學號是空的") }]}>
          <Input autoFocus maxLength={32} />
        </Form.Item>
        <Form.Item name="name" label={t("姓名")} rules={[{ required: true, whitespace: true, message: t("姓名是空的") }]}>
          <Input maxLength={80} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// Mounted only while open, so every opening starts with nothing chosen.
function AgentModal({ mode, classId, studentIds, studentAgents, assignable, onClose }: { mode: "assign" | "unassign"; classId: string; studentIds: string[]; studentAgents: StudentAgentRow[]; assignable: AgentRow[]; onClose: () => void }) {
  const { t } = useI18n();
  const act = useAct();
  const { message } = App.useApp();
  const [choice, setChoice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  // To take away: the agents the chosen students have, with how many of them.
  const held = new Map<string, { name: string; count: number }>();
  for (const row of studentAgents) {
    if (!studentIds.includes(row.rosterId)) continue;
    const entry = held.get(row.agentId) ?? { name: row.name, count: 0 };
    entry.count++;
    held.set(row.agentId, entry);
  }
  const options: SelectProps["options"] = mode === "assign" ? groupAgents(assignable) : [...held].map(([value, { name, count }]) => ({ value, label: t("{0}（{1} 位）", [name, count]) }));

  const confirm = async () => {
    if (busy || !choice) return;
    setBusy(true);
    try {
      if (mode === "assign") {
        const result = await act(assignStudentAgentsAction(classId, studentIds, choice));
        if (!result.ok) return;
        message.success(result.data?.added ? t("已為選取的學生指派 Agent") : t("選取的學生都已經有這個 Agent"));
      } else {
        const result = await act(unassignStudentAgentsAction(classId, studentIds, choice), { ok: t("已取消指派") });
        if (!result.ok) return;
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={mode === "assign" ? t("為 {0} 位學生指派 Agent", [studentIds.length]) : t("取消 {0} 位學生的 Agent", [studentIds.length])}
      okText={mode === "assign" ? t("指派") : t("取消指派")}
      okButtonProps={{ disabled: !choice, danger: mode === "unassign" }}
      cancelText={t("取消")}
      confirmLoading={busy}
      onOk={confirm}
      onCancel={onClose}
      destroyOnHidden
    >
      <p className={styles.hint}>
        {mode === "assign"
          ? t("只能選你所在專案中已發布的 Agent。學生能用的是全班的 Agent 加上這裡指派給他的。")
          : t("只會取消這裡指派給所選學生的 Agent，不影響全班共用的 Agent。")}
      </p>
      <Select
        showSearch
        value={choice}
        options={options}
        placeholder={options.length ? t("選擇 Agent") : mode === "assign" ? t("沒有可以加入的 Agent") : t("所選學生都沒有個別指派的 Agent")}
        aria-label={t("選擇 Agent")}
        optionFilterProp="label"
        style={{ width: "100%" }}
        onChange={(value) => setChoice(value)}
      />
    </Modal>
  );
}

function RemoveButton({ classId, student, disabled }: { classId: string; student: RosterStudent; disabled: boolean }) {
  const { t } = useI18n();
  const act = useAct();
  return (
    <Popconfirm
      title={t("移除 {0}？", [student.name])}
      description={t("名單上不再顯示，已有的互動紀錄仍會保留。")}
      okText={t("移除")}
      cancelText={t("取消")}
      onConfirm={() => act(removeStudentAction(classId, student.id), { ok: t("已從名單移除") })}
    >
      {/* Every row has the same button, so the name says whose it is. */}
      <Button type="link" danger disabled={disabled} aria-label={t("移除學生 {0}", [student.name])}>{t("移除")}</Button>
    </Popconfirm>
  );
}

type InviteMode = "all" | "selected" | "reset";

// The codes exist only in what the server returns, so the file is made at once and kept until the dialog closes.
function InviteModal({ mode, classId, studentIds, onClose }: { mode: InviteMode; classId: string; studentIds: string[]; onClose: () => void }) {
  const { t } = useI18n();
  const act = useAct();
  const [busy, setBusy] = useState(false);
  // State is read stale by a second click in the same tick; a second request would replace the codes of the first.
  const sending = useRef(false);
  const [result, setResult] = useState<{ invites: IssuedInvite[]; skipped: number } | null>(null);

  const save = (invites: IssuedInvite[]) => download(t("邀請連結") + ".csv", inviteCsv(invites, window.location.origin));
  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const response = await act(mode === "reset" ? resetBindingsAction(classId, studentIds) : issueInvitesAction(classId, mode === "all" ? "all" : studentIds));
      if (!response.ok || !response.data) return;
      setResult(response.data);
      if (response.data.invites.length > 0) save(response.data.invites);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  if (result) {
    return (
      // The codes exist only in this window; a click beside it must not throw them away.
      <Modal open title={t("邀請連結")} maskClosable={false} onCancel={onClose} footer={<Button type="primary" onClick={onClose}>{t("關閉")}</Button>} destroyOnHidden>
        {result.invites.length > 0 ? (
          <>
            <p>{t("已產生 {0} 位學生的邀請連結，並下載了 CSV 檔（學號、姓名、連結）。", [result.invites.length])}</p>
            <p>{t("連結只在這一次產生時看得到，關閉後無法再取得；遺失時請重新產生。")}</p>
            <Button icon={<DownloadOutlined />} onClick={() => save(result.invites)}>{t("再下載一次")}</Button>
          </>
        ) : (
          <p>{mode === "reset" ? t("選取的學生都還沒有綁定帳號，沒有需要重置的。") : t("沒有學生需要邀請連結，大家都已經綁定了。")}</p>
        )}
        {result.skipped > 0 && <p className={styles.hint}>{mode === "reset" ? t("另有 {0} 位學生尚未綁定，已略過。", [result.skipped]) : t("另有 {0} 位學生已綁定帳號，已略過。", [result.skipped])}</p>}
      </Modal>
    );
  }
  return (
    <Modal
      open
      title={mode === "reset" ? t("重置 {0} 位學生的綁定", [studentIds.length]) : mode === "selected" ? t("為 {0} 位學生產生邀請連結", [studentIds.length]) : t("產生全班的邀請連結")}
      okText={mode === "reset" ? t("重置並產生新連結") : t("產生並下載")}
      okButtonProps={{ danger: mode === "reset" }}
      cancelText={t("取消")}
      confirmLoading={busy}
      onOk={confirm}
      onCancel={onClose}
      destroyOnHidden
    >
      {mode === "reset" ? (
        <p>{t("已綁定的學生會被解除綁定，原來的帳號不能再使用這位學生的身分，原來的連結也會失效。系統會產生新的連結，請再發給這位學生。尚未綁定的學生不受影響。")}</p>
      ) : (
        <p>{mode === "all" ? t("為還沒有綁定帳號的學生產生邀請連結。") : t("為選取的學生中還沒有綁定帳號的人產生邀請連結。")}{t("這些學生之前發出的連結會失效，已經綁定的學生不受影響。")}</p>
      )}
      <p>{t("每位學生有自己專屬的連結，第一個用它登入的 Google 帳號會被綁定。請用 CSV 檔分別發給學生，系統不寄信。")}</p>
    </Modal>
  );
}

// The browser builds the file from what the page already shows, so nothing is requested from the server.
function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

// Everything that shows a message is a child of <App>, which is why RosterPanel itself uses no useAct.
export function RosterPanel({ classId, students, studentAgents, assignable, archived = false }: Props) {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<"paste" | "add" | "assign" | "unassign" | InviteMode | null>(null);
  const [selected, setSelected] = useState<Key[]>([]);
  const bound = students.filter((s) => s.bound).length;
  // A student removed since the selection was made is no longer chosen, so a change never names someone who is gone.
  const studentIds = useMemo(() => {
    const present = new Set(students.map((s) => s.id));
    return selected.filter((key): key is string => typeof key === "string" && present.has(key));
  }, [selected, students]);
  const agentsOf = useMemo(() => {
    const byStudent = new Map<string, StudentAgentRow[]>();
    for (const row of studentAgents) byStudent.set(row.rosterId, [...(byStudent.get(row.rosterId) ?? []), row]);
    return byStudent;
  }, [studentAgents]);
  const problemLabel = (problem: NonNullable<StudentAgentRow["problem"]>) => ({ archived: t("已封存"), unpublished: t("尚未發布"), projectInactive: t("專案已停用") })[problem];
  return (
    <App component={false}>
      <section className={styles.roster} aria-labelledby="roster-title">
        <header className={styles.header}>
          <h2 id="roster-title" className={styles.sectionTitle}>{t("名單")}</h2>
          <Space wrap>
            <Dropdown
              trigger={["click"]}
              menu={{
                items: [
                  { key: "template", icon: <FileTextOutlined />, label: t("取得試算表範本") },
                  // Nothing to download from an empty list.
                  ...(students.length ? [{ key: "current", icon: <DownloadOutlined />, label: t("下載當前名單") }] : []),
                  { key: "import", icon: <UploadOutlined />, label: t("從試算表匯入"), disabled: archived },
                ],
                onClick: ({ key }) => {
                  if (key === "template") download(t("名單範本") + ".csv", rosterCsv());
                  else if (key === "current") download(t("班級名單") + ".csv", rosterCsv(students));
                  else setDialog("paste");
                },
              }}
            >
              <Tooltip title={t("試算表")}>
                <Button icon={<FileExcelOutlined />} aria-label={t("試算表")} aria-haspopup="menu" />
              </Tooltip>
            </Dropdown>
            <Button icon={<LinkOutlined />} disabled={archived || students.length === bound} onClick={() => setDialog("all")}>{t("邀請連結")}</Button>
            <Button icon={<PlusOutlined />} disabled={archived} onClick={() => setDialog("add")}>{t("新增學生")}</Button>
          </Space>
        </header>
        {studentIds.length > 0 && (
          <div className={styles.selectionBar} role="status">
            <span>{t("已選 {0} 位", [studentIds.length])}</span>
            <Button disabled={archived} onClick={() => setDialog("assign")}>{t("指派 Agent")}</Button>
            <Button disabled={archived} onClick={() => setDialog("unassign")}>{t("取消指派 Agent")}</Button>
            <Button disabled={archived} onClick={() => setDialog("selected")}>{t("產生邀請連結")}</Button>
            <Button disabled={archived} danger onClick={() => setDialog("reset")}>{t("重置綁定")}</Button>
            <Button type="link" onClick={() => setSelected([])}>{t("清除選取")}</Button>
          </div>
        )}
        <Table
          size="middle"
          rowKey="id"
          rowSelection={
            archived
              ? undefined
              : {
                  selectedRowKeys: studentIds,
                  onChange: setSelected,
                  // "All" is every student of the list, not only the page that is showing.
                  selections: [Table.SELECTION_ALL, Table.SELECTION_NONE],
                  getCheckboxProps: (student) => ({ "aria-label": t("選取學生 {0}", [student.name]) }),
                }
          }
          pagination={students.length > 50 ? { pageSize: 50, hideOnSinglePage: true } : false}
          dataSource={students}
          locale={{ emptyText: t("名單還是空的。可以從試算表匯入，或一位一位新增。") }}
          scroll={{ x: "max-content" }}
          columns={[
            { title: t("學號"), dataIndex: "studentNo", width: 160 },
            { title: t("姓名"), dataIndex: "name" },
            {
              title: t("綁定狀態"),
              dataIndex: "bound",
              width: 140,
              render: (isBound: boolean) =>
                isBound ? <Tag icon={<CheckCircleOutlined />} color="success">{t("已綁定")}</Tag> : <Tag icon={<MinusCircleOutlined />}>{t("未綁定")}</Tag>,
            },
            {
              title: t("個別指派的 Agent"),
              render: (_, student) => {
                const own = agentsOf.get(student.id) ?? [];
                if (own.length === 0) return <span className={styles.meta}>-</span>;
                return (
                  <Space size={[4, 4]} wrap>
                    {own.map((a) => (
                      <Tag key={a.agentId} color={a.problem ? "warning" : undefined} title={a.problem ? problemLabel(a.problem) : undefined}>{a.name}</Tag>
                    ))}
                  </Space>
                );
              },
            },
            { title: <span className={styles.srOnly}>{t("移除")}</span>, width: 100, render: (_, student) => <RemoveButton classId={classId} student={student} disabled={archived} /> },
          ]}
        />
        <p className={styles.hint}>{t("{0} 位學生，已綁定 {1} 位", [students.length, bound])}</p>
        <p className={styles.hint}>{t("勾選學生後可以指派個別的 Agent、產生邀請連結或重置綁定；全班共用的 Agent 在「Agent 指派」分頁。")}</p>
        {dialog === "paste" && <PasteModal classId={classId} onClose={() => setDialog(null)} />}
        {dialog === "add" && <AddModal classId={classId} onClose={() => setDialog(null)} />}
        {(dialog === "all" || dialog === "selected" || dialog === "reset") && <InviteModal mode={dialog} classId={classId} studentIds={studentIds} onClose={() => setDialog(null)} />}
        {(dialog === "assign" || dialog === "unassign") && (
          <AgentModal mode={dialog} classId={classId} studentIds={studentIds} studentAgents={studentAgents} assignable={assignable} onClose={() => setDialog(null)} />
        )}
      </section>
    </App>
  );
}
