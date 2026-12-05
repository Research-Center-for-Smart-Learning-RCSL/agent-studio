"use client";

import { useEffect, useState } from "react";
import { Alert, App, Button, Card, Form, Input, Popconfirm, Segmented, Select, Space, Table, Tag, Tooltip, Typography } from "antd";
import { formatTaipei } from "@/lib/format-time";
import { useI18n } from "@/lib/i18n-client";
import type { ImportReport, KeyView, ProjectKeyOverview, ProjectKeysView, RegistryStatus } from "@/lib/project-key-rows";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { addProjectKeyAction, importRegistryKeysAction, revokeProjectKeyAction, verifyProjectKeyAction, type ActionResult } from "../../actions";
import styles from "./admin-panel.module.css";

type Act = <T>(promise: Promise<ActionResult<T>>, ok?: string) => Promise<ActionResult<T>>;

type Props = {
  isAdmin: boolean;
  organizations: { id: string; name: string; active: boolean }[];
  projects: { id: string; name: string; organizationId: string; active: boolean }[];
  act: Act;
};

type Row = { rowKey: string; project: ProjectKeysView; key: KeyView | null };
type FormValues = { projectId?: string; organizationId?: string; projectName?: string; key?: string };

/** How many problems of an import are listed before the rest is folded into a count. */
const PROBLEM_LINES = 12;

function RegistryTag({ status }: { status: RegistryStatus | null }) {
  const { t } = useI18n();
  // Null means the registry could not be read, so there is nothing to compare with.
  if (status === null) return <>-</>;
  if (status === "same") return <Tag color="green">{t("一致")}</Tag>;
  if (status === "different") {
    return (
      <Tooltip title={t("登錄表登記的是另一把金鑰。平板與機器人仍讀取登錄表，請在登錄表更新。")}>
        <Tag color="orange">{t("不同")}</Tag>
      </Tooltip>
    );
  }
  return (
    <Tooltip title={t("登錄表沒有這個專案，平板與機器人讀不到這把金鑰。")}>
      <Tag>{t("登錄表沒有")}</Tag>
    </Tooltip>
  );
}

export function ProjectKeysTab({ isAdmin, organizations, projects, act }: Props) {
  const { t, locale } = useI18n();
  const { message } = App.useApp();
  const phone = useMediaQuery(PHONE_QUERY);
  const [form] = Form.useForm<FormValues>();
  const [overview, setOverview] = useState<ProjectKeyOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  // A project added elsewhere on the page changes what can be chosen here.
  const signature = `${organizations.length}/${projects.length}`;

  useEffect(() => {
    let current = true;
    fetch("/api/admin/project-keys", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<ProjectKeyOverview>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        if (current) {
          setOverview(data);
          setFailed(false);
        }
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [reload, signature]);

  const organizationName = new Map(organizations.map((o) => [o.id, o.name]));
  const projectOptions = projects.filter((p) => p.active).map((p) => ({ value: p.id, label: `${organizationName.get(p.organizationId) ?? ""} / ${p.name}` }));
  const dropdown = { popupMatchSelectWidth: phone ? true : 480, classNames: { popup: { root: "admin-scope-dropdown" } } } as const;
  const time = (value: string | null) => (value ? formatTaipei(value, locale) : "-");

  const needle = search.trim().toLowerCase();
  const shown = (overview?.projects ?? []).filter((p) => !needle || `${p.organizationName} ${p.name}`.toLowerCase().includes(needle));
  const rows = shown.flatMap((project): Row[] => (project.keys.length ? project.keys.map((key) => ({ rowKey: `k${key.id}`, project, key })) : [{ rowKey: `p${project.projectId}`, project, key: null }]));
  const withoutKey = (overview?.projects ?? []).filter((p) => p.keys.length === 0).length;

  const reason = (code: ImportReport["problems"][number]["reason"]) => {
    switch (code) {
      case "not_project_key":
        return t("不是專案金鑰");
      case "unknown_project":
        return t("Studio 沒有這個專案");
      case "ambiguous_project":
        return t("Studio 有多個名稱相近的專案");
      case "refused":
        return t("OpenAI 拒絕這把金鑰");
      case "mismatch":
        return t("OpenAI 回報的專案與 Studio 不同");
    }
  };

  const add = async (values: FormValues) => {
    setBusy("add");
    try {
      const r = await act(
        addProjectKeyAction(mode === "existing" ? { key: values.key, projectId: values.projectId } : { key: values.key, organizationId: values.organizationId, projectName: values.projectName }),
      );
      if (r.ok && r.data) {
        if (r.data.status === "exists") message.info(t("這把金鑰已經存在"));
        else if (r.data.projectCreated) message.success(t("已建立專案「{0}」並加入金鑰（…{1}）", [r.data.projectName, r.data.lastFour]));
        else message.success(t("已加入金鑰（…{0}）", [r.data.lastFour]));
        // A stored key leaves the form; after a refusal it stays, so the project can be corrected and the key sent again.
        form.setFieldValue("key", undefined);
        setReload((n) => n + 1);
      }
    } finally {
      setBusy(null);
    }
  };

  const verify = async (id: number) => {
    setBusy(`verify:${id}`);
    try {
      const r = await act(verifyProjectKeyAction(id));
      if (r.ok && r.data) {
        if (r.data.ok) message.success(t("金鑰仍然有效"));
        else message.warning(t("OpenAI 不接受這把金鑰，或它屬於其他專案"));
        setReload((n) => n + 1);
      }
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: number) => {
    setBusy(`revoke:${id}`);
    try {
      const r = await act(revokeProjectKeyAction(id), t("已撤銷金鑰"));
      if (r.ok) setReload((n) => n + 1);
    } finally {
      setBusy(null);
    }
  };

  const importKeys = async () => {
    setBusy("import");
    try {
      const r = await act(importRegistryKeysAction());
      if (r.ok && r.data) {
        setReport(r.data);
        setReload((n) => n + 1);
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={styles.stack}>
      <Typography.Paragraph type="secondary" className={styles.formHint}>
        {t("金鑰只寫不讀：送出後不會再顯示，只留末四碼與指紋。撤銷只會讓 Studio 刪除並不再提供這把金鑰，它在 OpenAI 仍然有效，請另外到 OpenAI 刪除。")}
        {" "}
        {t("平板與機器人在更新前仍讀取 RCSL 登錄表，所以新增的金鑰也要登錄在 RCSL，「登錄表」欄會顯示兩邊是否一致。")}
      </Typography.Paragraph>
      <Card size="small" title={t("新增金鑰")} className={styles.card}>
        {isAdmin && (
          <Segmented<"existing" | "new">
            style={{ marginBottom: 8 }}
            value={mode}
            onChange={(value) => {
              setMode(value);
              form.resetFields(["projectId", "organizationId", "projectName"]);
            }}
            options={[
              { value: "existing", label: t("現有專案") },
              { value: "new", label: t("建立新專案") },
            ]}
          />
        )}
        <Form className={styles.form} form={form} layout="inline" size="small" onFinish={add}>
          {mode === "existing" ? (
            <Form.Item name="projectId" className={styles.scope} rules={[{ required: true, message: t("請選擇專案") }]}>
              <Select aria-label={t("選擇專案")} placeholder={t("選擇專案")} showSearch={{ optionFilterProp: "label" }} {...dropdown} options={projectOptions} />
            </Form.Item>
          ) : (
            <>
              <Form.Item name="organizationId" className={styles.field} rules={[{ required: true, message: t("請選擇組織") }]}>
                <Select
                  aria-label={t("加入到組織")}
                  placeholder={t("加入到組織")}
                  showSearch={{ optionFilterProp: "label" }}
                  options={organizations.filter((o) => o.active).map((o) => ({ value: o.id, label: o.name }))}
                />
              </Form.Item>
              <Form.Item name="projectName" className={styles.field} rules={[{ required: true, message: t("必填") }]}>
                <Input aria-label={t("新專案名稱")} placeholder={t("新專案名稱")} maxLength={150} />
              </Form.Item>
            </>
          )}
          <Form.Item name="key" className={styles.scope} rules={[{ required: true, message: t("必填") }]}>
            <Input.Password aria-label={t("專案金鑰")} placeholder={t("專案金鑰（sk-proj-… 或 sk-svcacct-…）")} autoComplete="new-password" spellCheck={false} visibilityToggle={false} maxLength={300} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy === "add"}>{t("新增")}</Button>
        </Form>
        {isAdmin && mode === "new" && (
          <Typography.Paragraph type="secondary" className={styles.formHint} style={{ marginTop: 8, marginBottom: 0 }}>
            {t("專案 ID 由金鑰向 OpenAI 查得。專案名稱要與登錄表使用的名稱相同，agent.rcsl.online 與 Logs 才找得到它。")}
          </Typography.Paragraph>
        )}
      </Card>

      {isAdmin && (
        <Space wrap>
          <Popconfirm
            title={t("從登錄表匯入金鑰？")}
            description={t("會逐一向 OpenAI 驗證登錄表的金鑰，約需一分鐘，只有 OpenAI 確認的才會存入。")}
            okText={t("匯入")}
            cancelText={t("取消")}
            placement="bottomLeft"
            onConfirm={importKeys}
          >
            <Button loading={busy === "import"}>{t("從登錄表匯入")}</Button>
          </Popconfirm>
        </Space>
      )}
      {report && (
        <Alert
          type={report.problems.length ? "warning" : "success"}
          showIcon
          closable={{ onClose: () => setReport(null) }}
          title={t("已匯入 {0} 把，已存在 {1} 把，{2} 把未匯入。", [report.imported, report.present, report.problems.length])}
          description={
            report.problems.length ? (
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {report.problems.slice(0, PROBLEM_LINES).map((problem, index) => (
                  <li key={index}>{`${problem.organization} / ${problem.project}：${reason(problem.reason)}`}</li>
                ))}
                {report.problems.length > PROBLEM_LINES && <li>{t("還有 {0} 筆", [report.problems.length - PROBLEM_LINES])}</li>}
              </ul>
            ) : undefined
          }
        />
      )}

      {failed && <Alert type="error" showIcon title={t("無法載入金鑰清單")} />}
      {overview && !overview.registryAvailable && <Alert type="warning" showIcon title={t("無法讀取 RCSL 登錄表，暫時不顯示與登錄表的比對。")} />}
      {overview && (
        <p>
          {t("{0} 個專案中，{1} 個尚無金鑰。", [overview.projects.length, withoutKey])}
        </p>
      )}
      <Input allowClear value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("搜尋專案")} aria-label={t("搜尋專案")} style={{ maxWidth: 320 }} />
      <Table<Row>
        size="small"
        rowKey="rowKey"
        loading={overview === null && !failed}
        dataSource={rows}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        scroll={{ x: "max-content" }}
        columns={[
          { title: t("專案"), render: (_, row) => `${row.project.organizationName} / ${row.project.name}` },
          {
            title: t("金鑰"),
            render: (_, row) =>
              row.key ? (
                <Space size={6}>
                  <Tag>{`…${row.key.lastFour}`}</Tag>
                  <Typography.Text type="secondary" code>{row.key.fingerprint}</Typography.Text>
                </Space>
              ) : (
                <Space size={6}>
                  <Tag>{t("尚無金鑰")}</Tag>
                  {!!row.project.registryKeys && <Typography.Text type="secondary">{t("登錄表有 {0} 把", [row.project.registryKeys])}</Typography.Text>}
                </Space>
              ),
          },
          { title: t("新增者"), render: (_, row) => (row.key ? `${row.key.createdBy} (${time(row.key.createdAt)})` : "-") },
          { title: t("最近驗證"), render: (_, row) => (row.key ? time(row.key.verifiedAt) : "-") },
          { title: t("登錄表"), render: (_, row) => (row.key ? <RegistryTag status={row.key.registry} /> : "-") },
          {
            title: t("操作"),
            render: (_, row) => {
              const key = row.key;
              if (!key) return null;
              return (
                <Space size={4}>
                  <Button size="small" loading={busy === `verify:${key.id}`} onClick={() => verify(key.id)}>{t("驗證")}</Button>
                  <Popconfirm
                    title={t("撤銷這把金鑰？")}
                    description={t("Studio 會刪除這把金鑰並不再提供它。它在 OpenAI 仍然有效，請另外到 OpenAI 刪除。")}
                    okText={t("撤銷")}
                    cancelText={t("取消")}
                    placement="topRight"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => revoke(key.id)}
                  >
                    <Button size="small" danger loading={busy === `revoke:${key.id}`}>{t("撤銷")}</Button>
                  </Popconfirm>
                </Space>
              );
            },
          },
        ]}
      />
    </div>
  );
}
