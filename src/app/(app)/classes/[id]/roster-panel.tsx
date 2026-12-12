"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, App, Button, Form, Input, Modal, Popconfirm, Space, Table, Tag } from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, MinusCircleOutlined, PlusOutlined, SnippetsOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import type { PlanCounts, PlannedRow } from "@/lib/roster-import";
import type { RosterStudent } from "@/lib/roster";
import { addStudentAction, importRosterAction, previewRosterAction, removeStudentAction } from "./roster-actions";
import styles from "../classes.module.css";

type Props = { classId: string; students: RosterStudent[] };

/**
 * Runs a server action, shows a refusal as an error, and refreshes the page after a change. It must be used by a
 * component that is rendered inside <App>: antd's message is taken from the nearest App, and outside one it is empty.
 */
function useAct() {
  const { error } = useI18n();
  const { message } = App.useApp();
  const router = useRouter();
  return async <T,>(promise: Promise<{ ok: true; data?: T } | { ok: false; error: string }>, options: { ok?: string; refresh?: boolean } = {}) => {
    const result = await promise;
    if (!result.ok) message.error(error(result.error));
    else {
      if (options.ok) message.success(options.ok);
      if (options.refresh !== false) router.refresh();
    }
    return result;
  };
}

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
      title={t("從試算表貼上名單")}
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

function RemoveButton({ classId, student }: { classId: string; student: RosterStudent }) {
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
      <Button type="link" danger aria-label={t("移除學生 {0}", [student.name])}>{t("移除")}</Button>
    </Popconfirm>
  );
}

// Everything that shows a message is a child of <App>, which is why RosterPanel itself uses no useAct.
export function RosterPanel({ classId, students }: Props) {
  const { t } = useI18n();
  const [dialog, setDialog] = useState<"paste" | "add" | null>(null);
  const bound = students.filter((s) => s.bound).length;
  return (
    <App component={false}>
      <section className={styles.roster} aria-labelledby="roster-title">
        <header className={styles.header}>
          <h2 id="roster-title" className={styles.sectionTitle}>{t("名單")}</h2>
          <Space wrap>
            <Button icon={<SnippetsOutlined />} onClick={() => setDialog("paste")}>{t("從試算表貼上")}</Button>
            <Button icon={<PlusOutlined />} onClick={() => setDialog("add")}>{t("新增學生")}</Button>
          </Space>
        </header>
        <Table
          size="middle"
          rowKey="id"
          pagination={students.length > 50 ? { pageSize: 50, hideOnSinglePage: true } : false}
          dataSource={students}
          locale={{ emptyText: t("名單還是空的。可以從試算表貼上，或一位一位新增。") }}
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
            { title: <span className={styles.srOnly}>{t("移除")}</span>, width: 100, render: (_, student) => <RemoveButton classId={classId} student={student} /> },
          ]}
        />
        <p className={styles.hint}>{t("{0} 位學生，已綁定 {1} 位", [students.length, bound])}</p>
        {dialog === "paste" && <PasteModal classId={classId} onClose={() => setDialog(null)} />}
        {dialog === "add" && <AddModal classId={classId} onClose={() => setDialog(null)} />}
      </section>
    </App>
  );
}
