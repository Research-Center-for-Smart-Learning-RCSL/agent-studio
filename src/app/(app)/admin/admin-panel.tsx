"use client";
import { useI18n } from "@/lib/i18n-client";
import { formatTaipei } from "@/lib/format-time";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Alert, App, Badge, Button, Card, Drawer, Form, Input, InputNumber, Popconfirm, Radio, Segmented, Select, Space, Switch, Table, Tabs, Tag, Tooltip, Typography } from "antd";
import { HistoryOutlined } from "@ant-design/icons";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import type { SecretGrant } from "@/db/schema";
import { maxModelPresets, type ModelPreset } from "@/lib/models";
import { formatPlace, isPublicIp } from "@/lib/login-place";
import { grantEffect, type MembershipRole, type MembershipScope } from "@/lib/org-admin";
import { parseModelLimits, type ModelLimits } from "@/lib/model-limits";
import type { Candidate } from "@/lib/rcsl-registry";
import { formatPrice, type ModelPrice } from "@/lib/model-price";
import styles from "./admin-panel.module.css";
import { DirectoryRobot } from "../directory-robot";
import { AnnouncementsTab, type AdminAnnouncement } from "./announcements-tab";
import { ProjectKeysTab, entryWorkspace, type KeysWorkspace } from "./project-keys-tab";
import { RequestLogsTab } from "./request-logs-tab";
import { useRegistryDrift, type DriftState } from "./use-registry-drift";
import {
  addMembershipsAction,
  deleteSecretAction,
  deleteUserAction,
  removeMembershipAction,
  fetchModelPricesAction,
  saveModelPresetsAction,
  setAdminAction,
  setSecretAction,
  setSecretGrantAction,
  addOrganizationAction,
  addProjectAction,
  type ActionResult,
} from "../../actions";

type Props = {
  me: string;
  /** Admins see and change everything; an organization manager only their organizations'. */
  isAdmin: boolean;
  managedOrgIds: string[];
  /** `student`: the account exists only because a student was bound to a class, so the list hides it by default. */
  users: { email: string; name: string | null; isAdmin: boolean; student: boolean; lastSeenAt: string | null }[];
  memberships: { id: number; userEmail: string; organizationId: string | null; projectId: string | null; role: "viewer" | "editor" | "manager" }[];
  organizations: { id: string; name: string; active: boolean }[];
  projects: { id: string; name: string; organizationId: string; active: boolean }[];
  secrets: { name: string; description: string; organizationId: string | null; grants: SecretGrant[]; updatedBy: string | null; updatedAt: string }[];
  audit: { id: number; actor: string | null; action: string; targetType: string; targetId: string; detail: unknown; createdAt: string }[];
  mcpWithoutSecret: { id: string; name: string; servers: string[] }[];
  unapprovedReferences: { id: string; name: string; projectId: string; serverUrl: string | null; field: string; secret: string }[];
  modelPresets: ModelPreset[];
  announcements: AdminAnnouncement[];
  /** Newest first; empty unless the viewer is an administrator. */
  logins: { id: number; email: string; ip: string | null; country: string | null; region: string | null; city: string | null; isp: string | null; at: string }[];
};

const time = (value: string | null, locale: string) => (value ? formatTaipei(value, locale) : "-");

export function AdminPanel(props: Props) {
  const { t } = useI18n();
  const drift = useRegistryDrift(props.isAdmin);
  const [keysWorkspace, setKeysWorkspace] = useState<KeysWorkspace>("projects");
  const awaiting = props.isAdmin ? drift.drift?.pending.length ?? 0 : 0;
  const items = [
    { key: "members", label: t("成員與權限"), children: <Members {...props} /> },
    { key: "secrets", label: t("憑證"), children: <Secrets {...props} /> },
    // The count is of registry keys Studio never took in, so an administrator sees them without opening the tab.
    { key: "keys", label: awaiting > 0 ? <Space size={6}>{t("專案金鑰")}<Badge count={awaiting} size="small" /></Space> : t("專案金鑰"), children: <ProjectKeys {...props} drift={drift} workspace={keysWorkspace} onWorkspace={setKeysWorkspace} /> },
    // Named differently from the "系統公告" page in the header, which is where announcements are read.
    ...(props.isAdmin ? [{ key: "announcements", label: t("公告管理"), children: <Announcements {...props} /> }] : []),
    { key: "records", label: t("紀錄"), children: <Records {...props} /> },
    ...(props.isAdmin ? [{ key: "more", label: t("更多"), children: <More {...props} /> }] : []),
];
  return (
    <App className={styles.page}>
      <Tabs
        size="small"
        tabBarGutter={16}
        // onChange fires only when another tab becomes active, so clicking the open tab leaves the chosen view alone.
        onChange={(tab) => {
          if (tab === "keys") setKeysWorkspace(entryWorkspace(props.isAdmin, awaiting));
        }}
        // On a phone the tabs fill two rows of equal width.
        style={{ "--tab-columns": Math.ceil(items.length / 2) } as React.CSSProperties}
        // Title, tabs and mascot share one row, so the page below gets the height.
        tabBarExtraContent={{
          left: <h1 className={styles.title}>{t("管理")}</h1>,
          right: <DirectoryRobot variant="admin" size="compact" />,
        }}
        items={items}
      />
    </App>
  );
}

function useAction() {
  const { error } = useI18n();
  const router = useRouter();
  const { message } = App.useApp();
  return async <T,>(p: Promise<ActionResult<T>>, ok?: string) => {
    const r = await p;
    if (!r.ok) message.error(error(r.error));
    else {
      if (ok) message.success(ok);
      router.refresh();
    }
    return r;
  };
}

/** Two views behind one tab, so the tab bar stays short. */
function Views({ views }: { views: { key: string; label: string; content: React.ReactNode }[] }) {
  const [view, setView] = useState(views[0].key);
  const current = views.find((v) => v.key === view) ?? views[0];
  return (
    <div className={styles.stack}>
      {views.length > 1 && <Segmented value={current.key} onChange={setView} options={views.map((v) => ({ value: v.key, label: v.label }))} />}
      {current.content}
    </div>
  );
}

function Records(props: Props) {
  const { t } = useI18n();
  return <Views views={[{ key: "audit", label: t("操作紀錄"), content: <Audit {...props} /> }, ...(props.isAdmin ? [{ key: "requests", label: t("請求紀錄"), content: <RequestLogsTab /> }] : [])]} />;
}

function More(props: Props) {
  const { t } = useI18n();
  return (
    <Views
      views={[
        { key: "models", label: t("模型"), content: <ModelPresets key={JSON.stringify(props.modelPresets)} {...props} /> },
        { key: "directory", label: t("組織與專案"), content: <Directory {...props} /> },
      ]}
    />
  );
}

function Announcements(props: Props) {
  return <AnnouncementsTab announcements={props.announcements} act={useAction()} />;
}

function ProjectKeys(props: Props & { drift: DriftState; workspace: KeysWorkspace; onWorkspace: (value: KeysWorkspace) => void }) {
  return <ProjectKeysTab isAdmin={props.isAdmin} organizations={props.organizations} projects={props.projects} act={useAction()} drift={props.drift} workspace={props.workspace} onWorkspace={props.onWorkspace} />;
}

type GrantValues = { emails: string[]; scope: MembershipScope; organizationIds: string[]; organizationId?: string; projectIds: string[]; role: MembershipRole };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** How many warnings the grant preview lists before folding the rest into a count. */
const PREVIEW_LINES = 4;

function Members(props: Props) {
  const { t, locale } = useI18n();
  const act = useAction();
  const { message } = App.useApp();
  const [openLogins, setOpenLogins] = useState<string[]>([]);
  const [form] = Form.useForm<GrantValues>();
  const scope = Form.useWatch("scope", form) ?? "organization";
  const emails = Form.useWatch("emails", form);
  const organizationIds = Form.useWatch("organizationIds", form);
  const organizationId = Form.useWatch("organizationId", form);
  const projectIds = Form.useWatch("projectIds", form);
  const role = Form.useWatch("role", form) ?? "editor";
  const orgName = new Map(props.organizations.map((o) => [o.id, o.name]));
  const projectName = new Map(props.projects.map((p) => [p.id, `${orgName.get(p.organizationId)} / ${p.name}`]));
  const roleName = (r: MembershipRole) => (r === "manager" ? t("組織管理者") : r === "editor" ? t("編輯") : t("檢視"));
  // On a phone each member is a card and the authorization form opens on demand, so the list stays in view while it is reviewed.
  const phone = useMediaQuery(PHONE_QUERY);
  const [grantOpen, setGrantOpen] = useState(false);
  const [showStudents, setShowStudents] = useState(false);
  const studentCount = props.users.filter((u) => u.student).length;
  const listedUsers = showStudents ? props.users : props.users.filter((u) => !u.student);
  // Each cell names its column for the phone card, where the header row is hidden.
  const labelled = (title: string) => ({ onCell: () => ({ "data-label": title }) as React.HTMLAttributes<HTMLElement> });

  // What the grant would do to people who already hold something, so a lower role or a useless project grant is seen before it is saved.
  const preview = (() => {
    const people = [...new Set((emails ?? []).map((e) => e.trim().toLowerCase()).filter((e) => EMAIL.test(e)))];
    const targets = scope === "organization" ? (organizationIds ?? []).map((id) => ({ id, label: orgName.get(id) ?? id, organization: id })) : (projectIds ?? []).map((id) => ({ id, label: projectName.get(id) ?? id, organization: organizationId ?? "" }));
    const lines: { lower: boolean; text: string }[] = [];
    for (const email of people) {
      for (const target of targets) {
        const mine = props.memberships.filter((m) => m.userEmail === email);
        const current = mine.find((m) => (scope === "organization" ? m.organizationId === target.id : m.projectId === target.id))?.role ?? null;
        const inherited = scope === "project" ? (mine.find((m) => m.organizationId === target.organization)?.role ?? null) : null;
        const effect = grantEffect(role, current, inherited);
        if (effect === "lower") lines.push({ lower: true, text: t("{0} 在「{1}」的角色會由{2}改為{3}", [email, target.label, roleName(current!), roleName(role)]) });
        else if (effect === "unchanged") lines.push({ lower: false, text: t("{0} 在「{1}」已是{2}，不會變更", [email, target.label, roleName(role)]) });
        else if (effect === "ineffective") lines.push({ lower: false, text: t("{0} 已透過整個組織擁有「{1}」的{2}，這項授權不會改變權限", [email, target.label, roleName(inherited!)]) });
      }
    }
    return lines;
  })();

  const grantFormBody = (
    <>
    <Form
      className={styles.form}
      form={form}
      layout="inline"
      size="small"
      onValuesChange={(changed, all) => {
        // Managing is over a whole organization and a project grant must stay inside one organization, so changing the scope starts those choices over.
        if (changed.scope) {
          form.setFieldsValue({ projectIds: [], role: "editor" });
          if (changed.scope === "project" && !all.organizationId && all.organizationIds?.length === 1) form.setFieldValue("organizationId", all.organizationIds[0]);
        }
        if (changed.organizationId !== undefined) form.setFieldValue("projectIds", []);
      }}
      initialValues={{
        scope: "organization",
        role: "editor",
        emails: [],
        projectIds: [],
        organizationIds: props.organizations.length === 1 ? [props.organizations[0].id] : [],
        organizationId: props.organizations.length === 1 ? props.organizations[0].id : undefined,
      }}
      onFinish={async (values) => {
        const r = await act(
          addMembershipsAction({
            emails: values.emails,
            scope: values.scope,
            organizationIds: values.scope === "organization" ? values.organizationIds : [values.organizationId!],
            projectIds: values.scope === "project" ? values.projectIds : [],
            role: values.role,
          }),
        );
        if (r.ok) {
          const done = r.data?.granted ?? 0;
          if (done === 0) message.info(t("沒有變更，權限本來就相同"));
          else message.success(done === 1 ? t("已授權") : t("已授權 {0} 筆", [done]));
          form.setFieldsValue({ emails: [], projectIds: [] });
          if (scope === "organization" && props.organizations.length !== 1) form.setFieldValue("organizationIds", []);
          setGrantOpen(false);
        }
      }}
    >
      <Form.Item
        name="emails"
        className={styles.emails}
        rules={[{ required: true, type: "array", min: 1, message: t("請輸入 email") }, { validator: async (_, value: string[]) => { if ((value ?? []).some((e) => !EMAIL.test(e.trim()))) throw new Error(t("email 格式不正確")); } }]}
      >
        <Select
          mode="tags"
          aria-label={t("Google 帳號 email")}
          placeholder={t("Google 帳號 email")}
          tokenSeparators={[",", ";", " ", "\n", "\t"]}
          open={false}
          suffix={null}
        />
      </Form.Item>
      <Form.Item name="scope">
        <Segmented
          options={[
            { value: "organization", label: t("整個組織") },
            { value: "project", label: t("指定專案") },
          ]}
        />
      </Form.Item>
      {scope === "organization" ? (
        <Form.Item name="organizationIds" className={styles.scope} rules={[{ required: true, type: "array", min: 1, message: t("請選擇組織") }]}>
          <Select
            mode="multiple"
            aria-label={t("選擇組織")}
            popupMatchSelectWidth={phone ? true : 480}
            classNames={{ popup: { root: "admin-scope-dropdown" } }}
            showSearch={{ optionFilterProp: "label" }}
            placeholder={t("選擇組織")}
            options={props.organizations.map((o) => ({ value: o.id, label: o.name }))}
          />
        </Form.Item>
      ) : (
        <>
          <Form.Item name="organizationId" className={styles.scope} rules={[{ required: true, message: t("請選擇組織") }]}>
            <Select
              aria-label={t("選擇組織")}
              popupMatchSelectWidth={phone ? true : 480}
              classNames={{ popup: { root: "admin-scope-dropdown" } }}
              showSearch={{ optionFilterProp: "label" }}
              placeholder={t("選擇組織")}
              options={props.organizations.map((o) => ({ value: o.id, label: o.name }))}
            />
          </Form.Item>
          <Form.Item name="projectIds" className={styles.scope} rules={[{ required: true, type: "array", min: 1, message: t("請選擇專案") }]}>
            <Select
              mode="multiple"
              aria-label={t("選擇專案")}
              disabled={!organizationId}
              popupMatchSelectWidth={phone ? true : 480}
              showSearch={{ optionFilterProp: "label" }}
              placeholder={t("選擇專案")}
              options={props.projects.filter((p) => p.organizationId === organizationId).map((p) => ({ value: p.id, label: p.name }))}
            />
          </Form.Item>
        </>
      )}
      <Form.Item name="role">
        <Radio.Group
          optionType="button"
          buttonStyle="solid"
          options={[
            { value: "editor", label: t("可編輯") },
            { value: "viewer", label: t("只能檢視") },
            // Managing is over a whole organization, so it is offered only with that scope.
            ...(scope === "organization" ? [{ value: "manager", label: t("組織管理者") }] : []),
          ]}
        />
      </Form.Item>
      <Button type="primary" htmlType="submit">
        {t("授權")}</Button>
    </Form>
    <Typography.Text type="secondary" className={styles.grantHint}>{t("可一次貼上多個 email，以逗號、空白、換行或 Tab 分隔。")}</Typography.Text>
    {preview.length > 0 && (
      <Alert
        className={styles.preview}
        type={preview.some((l) => l.lower) ? "warning" : "info"}
        showIcon
        title={
          <>
            {preview.slice(0, PREVIEW_LINES).map((l) => <div key={l.text}>{l.text}</div>)}
            {preview.length > PREVIEW_LINES && <div>{t("另有 {0} 項", [preview.length - PREVIEW_LINES])}</div>}
          </>
        }
      />
    )}
    </>
  );

  return (
    <div className={styles.stack}>
      {studentCount > 0 && (
        <Space>
          <Switch size="small" checked={showStudents} onChange={setShowStudents} aria-label={t("顯示學生帳號")} />
          <Typography.Text type="secondary">{showStudents ? t("顯示學生帳號（{0}）", [studentCount]) : t("已隱藏 {0} 個學生帳號", [studentCount])}</Typography.Text>
        </Space>
      )}
      <Table
        className={styles.membersTable}
        scroll={phone ? undefined : { x: 720 }}
        rowKey="email"
        size="small"
        dataSource={listedUsers}
        pagination={false}
        columns={[
          { title: t("帳號"), dataIndex: "email", ...labelled(""), render: (e: string, u) => <Space orientation="vertical" size={0}>{e}<Typography.Text type="secondary" style={{ fontSize: 12 }}>{u.name}</Typography.Text></Space> },
          {
            title: t("權限"),
            ...labelled(t("權限")),
            // Memberships wrap onto new lines: a person with many would otherwise stretch the table far to the right.
            render: (_, u) => (
              <Space wrap size={[4, 6]} className={styles.memberships}>
                {props.memberships
                  .filter((m) => m.userEmail === u.email)
                  .map((m) => (
                    <Tag
                      key={m.id}
                      color={m.role === "manager" ? "gold" : m.role === "editor" ? "green" : "default"}
                      closable={props.isAdmin || m.userEmail !== props.me}
                      onClose={(e) => {
                        e.preventDefault();
                        act(removeMembershipAction(m.id), t("已移除"));
                      }}
                    >
                      {m.organizationId ? t("組織：{0}", [orgName.get(m.organizationId)]) : t("專案：{0}", [projectName.get(m.projectId!)])}（{m.role === "manager" ? t("組織管理者") : m.role === "editor" ? t("編輯") : t("檢視")}）
                    </Tag>
                  ))}
              </Space>
            ),
          },
          ...(props.isAdmin ? [{
            title: t("管理員"),
            ...labelled(t("管理員")),
            width: 90,
            render: (_: unknown, u: Props["users"][number]) => (
              <Switch size="small" checked={u.isAdmin} disabled={u.email === props.me} onChange={(on) => act(setAdminAction(u.email, on))} />
            ),
          }] : []),
          {
            title: t("最近登入"),
            ...labelled(t("最近登入")),
            width: props.isAdmin ? 230 : 170,
            render: (_, u) => {
              const last = props.isAdmin ? props.logins.find((l) => l.email === u.email) : undefined;
              if (!last) return time(u.lastSeenAt, locale);
              const place = formatPlace(last);
              return (
                <Space orientation="vertical" size={0}>
                  <span>
                    {time(u.lastSeenAt, locale)}
                    <Tooltip title={t("歷史")}>
                      <Button
                        size="small"
                        className={styles.historyToggle}
                        type={openLogins.includes(u.email) ? "primary" : "text"}
                        ghost={openLogins.includes(u.email)}
                        icon={<HistoryOutlined />}
                        aria-label={t("歷史")}
                        aria-expanded={openLogins.includes(u.email)}
                        onClick={() => setOpenLogins((keys) => (keys.includes(u.email) ? keys.filter((k) => k !== u.email) : [...keys, u.email]))}
                      />
                    </Tooltip>
                  </span>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>{last.ip ?? "-"}</Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }} title={last.isp ?? undefined}>
                    {place || (last.ip && !isPublicIp(last.ip) ? t("內部網路") : "-")}
                  </Typography.Text>
                </Space>
              );
            },
          },
          ...(props.isAdmin ? [{ title: t("操作"), ...labelled(""), width: 80, render: (_: unknown, u: Props["users"][number]) => u.email === props.me ? null : (
            <Popconfirm title={t("刪除 {0}？", [u.email])} description={t("此帳號的所有組織及專案權限也會移除；再次登入會重新建立帳號；環境設定中的管理員仍會自動取得管理員權限。")} okText={t("刪除")} cancelText={t("取消")} onConfirm={() => act(deleteUserAction(u.email), t("帳號已刪除"))}>
              <Button size="small" type="link" danger>{t("刪除")}</Button>
            </Popconfirm>
          ) }] : []),
        ]}
        expandable={props.isAdmin ? {
          showExpandColumn: false,
          expandedRowKeys: openLogins,
          rowExpandable: (u) => props.logins.some((l) => l.email === u.email),
          expandedRowRender: (u) => (
            <div className={styles.loginHistory}>
              {props.logins.filter((l) => l.email === u.email).map((l) => (
                <div key={l.id} className={styles.loginRow}>
                  <span>{time(l.at, locale)}</span>
                  <span>{l.ip ?? "-"}</span>
                  <span>{formatPlace(l) || (l.ip && !isPublicIp(l.ip) ? t("內部網路") : "-")}</span>
                  <Typography.Text type="secondary">{l.isp ?? ""}</Typography.Text>
                </div>
              ))}
            </div>
          ),
        } : undefined}
      />
      {phone ? (
        <>
          <Button type="primary" size="large" block onClick={() => setGrantOpen(true)}>+ {t("授權")}</Button>
          <Drawer title={t("授權")} placement="bottom" size="auto" open={grantOpen} onClose={() => setGrantOpen(false)}>
            <div className={`${styles.page} ${styles.drawerForm}`}>{grantFormBody}</div>
          </Drawer>
        </>
      ) : (
        <Card size="small" title={t("授權")} className={`${styles.card} ${styles.dockCard}`}>
          {grantFormBody}
        </Card>
      )}
    </div>
  );
}

function Secrets(props: Props) {
  const { t, locale } = useI18n();
  const act = useAction();
  const [form] = Form.useForm<{ name: string; value: string; description: string; organizationId?: string }>();
  const orgName = new Map(props.organizations.map((o) => [o.id, o.name]));
  const [grantForm] = Form.useForm<SecretGrant & { name: string }>();
  const projectLabel = (id: string) => {
    const project = props.projects.find((item) => item.id === id);
    const organization = props.organizations.find((item) => item.id === project?.organizationId);
    return project ? [organization?.name, project.name].filter(Boolean).join(" / ") : id;
  };
  return (
    <div className={styles.stack}>
      {props.unapprovedReferences.length > 0 && (
        <Alert
          type="error"
          title={t("以下發布版本需要 MCP 憑證授權")}
          description={
            <ul style={{ margin: 0 }}>
              {props.unapprovedReferences.map((reference, index) => (
                <li key={`${reference.id}-${index}`}>
                  <Link href={`/agents/${reference.id}`}>{reference.name}</Link>
                  {" · "}{projectLabel(reference.projectId)}{" · "}
                  <code>{reference.secret}</code>{" · "}
                  <code>{reference.serverUrl ?? t("需要 HTTPS MCP 伺服器網址")}</code>{" · "}
                  <code>{reference.field}</code>
                  {reference.serverUrl && props.secrets.some((secret) => secret.name === reference.secret) && (
                    <Button type="link" size="small" onClick={() => grantForm.setFieldsValue({
                      name: reference.secret, projectId: reference.projectId, serverUrl: reference.serverUrl!, field: reference.field,
                    })}>{t("填入授權資料")}</Button>
                  )}
                </li>
              ))}
            </ul>
          }
        />
      )}
      {props.mcpWithoutSecret.length > 0 && (
        <Alert
          type="warning"
          title={t("以下發布中的 agent 有 MCP 工具但沒有設定憑證。如果該伺服器需要授權，請在工具設定中加上憑證參照。")}
          description={
            <ul style={{ margin: 0 }}>
              {props.mcpWithoutSecret.map((a) => (
                <li key={a.id}>
                  <Link href={`/agents/${a.id}`}>{a.name}</Link>：{a.servers.join(", ")}
                </li>
              ))}
            </ul>
          }
        />
      )}
      <Card size="small" title={t("新增或更新憑證")} className={styles.card}>
        <Typography.Paragraph type="secondary" className={styles.formHint}>
          {t("將憑證授權給指定的專案、HTTPS MCP 伺服器和欄位後，工具就能使用")}{" "}<code>{"{{secret:name}}"}</code>{"。"}
        </Typography.Paragraph>
        <Form
          className={styles.form}
          form={form}
          layout="inline"
          size="small"
          initialValues={{ organizationId: props.isAdmin ? undefined : props.organizations[0]?.id }}
          onFinish={async (values) => {
            const r = await act(setSecretAction({ ...values, description: values.description ?? "" }), t("已儲存"));
            if (r.ok) form.resetFields(["name", "value", "description"]);
          }}
        >
          {/* A credential belongs to one organization, whose managers may change it; an admin may leave it global. */}
          <Form.Item name="organizationId" className={styles.field} rules={[{ required: !props.isAdmin }]}>
            <Select
              aria-label={t("所屬組織")}
              placeholder={props.isAdmin ? t("全域（僅管理員）") : t("所屬組織")}
              allowClear={props.isAdmin}
              showSearch={{ optionFilterProp: "label" }}
              options={props.organizations.map((o) => ({ value: o.id, label: o.name }))}
            />
          </Form.Item>
          <Form.Item name="name" className={styles.field} rules={[{ required: true }]}>
            <Input aria-label={t("名稱")} placeholder={t("名稱")} />
          </Form.Item>
          <Form.Item name="value" className={styles.field} rules={[{ required: true }]}>
            <Input.Password aria-label={t("值")} placeholder={t("值")} autoComplete="new-password" />
          </Form.Item>
          <Form.Item name="description" className={styles.field}>
            <Input aria-label={t("說明（選填）")} placeholder={t("說明（選填）")} />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            {t("儲存")}</Button>
        </Form>
      </Card>
      <Card size="small" title={t("授權 MCP 憑證")} className={styles.card}>
        <Form
          className={styles.form}
          form={grantForm}
          layout="inline"
          size="small"
          initialValues={{ field: "authorization" }}
          onFinish={async ({ name, ...grant }) => {
            const result = await act(setSecretGrantAction(name, grant, true), t("已儲存"));
            if (result.ok) grantForm.resetFields();
          }}
        >
          <Form.Item name="name" className={styles.field} rules={[{ required: true }]}>
            <Select aria-label={t("憑證")} placeholder={t("憑證")} options={props.secrets.map(({ name }) => ({ value: name, label: name }))} />
          </Form.Item>
          <Form.Item name="projectId" className={styles.field} rules={[{ required: true }]}>
            <Select aria-label={t("專案")} placeholder={t("專案")} options={props.projects.map(({ id }) => ({ value: id, label: projectLabel(id) }))} />
          </Form.Item>
          <Form.Item name="serverUrl" className={styles.field} rules={[{ required: true }]}>
            <Input aria-label={t("HTTPS MCP 伺服器網址")} placeholder={t("HTTPS MCP 伺服器網址")} />
          </Form.Item>
          <Form.Item name="field" className={styles.field} rules={[{ required: true }]}>
            <Input aria-label={t("MCP 憑證欄位")} placeholder="authorization / headers.x-api-key" />
          </Form.Item>
          <Button type="primary" htmlType="submit">{t("儲存")}</Button>
        </Form>
      </Card>
      <Table
        scroll={{ x: "max-content" }}
        rowKey="name"
        size="small"
        pagination={false}
        dataSource={props.secrets}
        columns={[
          { title: t("名稱"), dataIndex: "name", render: (n: string) => <code>{n}</code> },
          { title: t("說明"), dataIndex: "description" },
          { title: t("所屬組織"), width: 200, render: (_, s) => s.organizationId ? (orgName.get(s.organizationId) ?? s.organizationId) : <Typography.Text type="secondary">{t("全域（僅管理員）")}</Typography.Text> },
          {
            title: t("MCP 憑證授權"),
            render: (_, secret) => (
              <Space orientation="vertical" size={0}>
                {secret.grants.map((grant) => (
                  <span key={`${grant.projectId}/${grant.serverUrl}/${grant.field}`}>
                    {projectLabel(grant.projectId)}{" · "}<code>{grant.serverUrl}</code>{" · "}<code>{grant.field}</code>
                    <Popconfirm title={t("撤銷此 MCP 憑證授權？")} onConfirm={() => act(setSecretGrantAction(secret.name, grant, false), t("已刪除"))}>
                      <Button size="small" type="link" danger>{t("撤銷")}</Button>
                    </Popconfirm>
                  </span>
                ))}
              </Space>
            ),
          },
          { title: t("更新者"), dataIndex: "updatedBy", width: 220 },
          { title: t("更新時間"), width: 170, render: (_, s) => time(s.updatedAt, locale) },
          {
            title: "",
            width: 80,
            render: (_, s) => (
              <Popconfirm title={t("刪除 {0}？", [s.name])} description={t("參照它的 agent 會無法被學生端取得。")} onConfirm={() => act(deleteSecretAction(s.name), t("已刪除"))}>
                <Button size="small" type="link" danger>
                  {t("刪除")}</Button>
              </Popconfirm>
            ),
          },
        ]}
      />
    </div>
  );
}

function ModelPresets(props: Props) {
  const { t, error } = useI18n();
  const act = useAction();
  const [rows, setRows] = useState<ModelPreset[]>(props.modelPresets);
  const [busy, setBusy] = useState(false);
  const [fetching, setFetching] = useState(false);
  const { message } = App.useApp();
  const changed = JSON.stringify(rows) !== JSON.stringify(props.modelPresets);
  // Fills the rows only; the administrator reviews them and saves, so a page that changed shape cannot overwrite prices.
  const refreshPrices = async () => {
    setFetching(true);
    const result = await fetchModelPricesAction(rows.map((row) => row.model).filter(Boolean));
    setFetching(false);
    if (!result.ok || !result.data) {
      message.error(error(result.ok ? "價格頁沒有回傳資料" : result.error));
      return;
    }
    const { prices, missing, asOf } = result.data;
    const lines: string[] = [];
    setRows(
      rows.map((row) => {
        const found = prices[row.model];
        if (!found) return row;
        const same = row.price && row.price.input === found.input && row.price.output === found.output;
        lines.push(`${row.model} ${formatPrice({ ...found, as_of: asOf })}${same ? ` (${t("未變")})` : ""}`);
        return same ? row : { ...row, price: { ...found, as_of: asOf } };
      }),
    );
    message.info(
      [lines.length ? t("已讀取價格，確認後請按「儲存」：{0}", [lines.join("；")]) : t("價格頁沒有符合的模型"), missing.length ? t("找不到價格：{0}", [missing.join("、")]) : ""]
        .filter(Boolean)
        .join(" "),
      10,
    );
  };
  const update = (index: number, patch: Partial<ModelPreset>) => setRows(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const move = (index: number, by: number) => {
    const next = [...rows];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    setRows(next);
  };
  return (
    <div style={{ maxWidth: 640 }}>
      <p>{t("編輯器的模型下拉選單只會列出這裡的模型，使用者仍可手動輸入其他模型。標示為較貴的模型被選取時，編輯器會顯示費用提醒。")}</p>
      <Space orientation="vertical" style={{ width: "100%" }}>
        {rows.map((row, index) => (
          <div key={index} style={{ width: "100%" }}>
          <Space wrap>
            <Input
              aria-label={t("模型 ID")}
              style={{ width: 260 }}
              value={row.model}
              onChange={(event) => update(index, { model: event.target.value })}
            />
            <Switch
              aria-label={t("費用較高提醒")}
              checked={row.costly}
              checkedChildren={t("費用較高提醒")}
              unCheckedChildren={t("不提醒")}
              onChange={(costly) => update(index, { costly })}
            />
            <Button size="small" disabled={index === 0} onClick={() => move(index, -1)} aria-label={t("上移")}>↑</Button>
            <Button size="small" disabled={index === rows.length - 1} onClick={() => move(index, 1)} aria-label={t("下移")}>↓</Button>
            <Button size="small" danger onClick={() => setRows(rows.filter((_, i) => i !== index))}>{t("刪除")}</Button>
          </Space>
          <PriceField value={row.price} onChange={(price) => update(index, { price })} />
          <LimitsField value={row.limits} onChange={(limits) => update(index, { limits })} />
          </div>
        ))}
        {rows.length === 0 && <Typography.Text type="secondary">{t("目前沒有預設模型，使用者只能手動輸入。")}</Typography.Text>}
        <Space>
          <Button disabled={rows.length >= maxModelPresets} onClick={() => setRows([...rows, { model: "", costly: false }])}>{t("新增模型")}</Button>
          <Button
            type="primary"
            disabled={!changed}
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await act(saveModelPresetsAction(rows), t("已儲存"));
              setBusy(false);
            }}
          >
            {t("儲存")}
          </Button>
          <Button disabled={!changed} onClick={() => setRows(props.modelPresets)}>{t("還原")}</Button>
          <Button loading={fetching} disabled={rows.length === 0} onClick={refreshPrices}>{t("從 OpenAI 更新價格")}</Button>
        </Space>
      </Space>
    </div>
  );
}

/** Standard short-context USD per million tokens; a half-filled pair is held here and only a complete one is saved. */
function PriceField(props: { value: ModelPrice | null | undefined; onChange: (price: ModelPrice | null) => void }) {
  const { t } = useI18n();
  const [partial, setPartial] = useState<{ input: number | null; output: number | null } | null>(null);
  const input = partial ? partial.input : (props.value?.input ?? null);
  const output = partial ? partial.output : (props.value?.output ?? null);
  const change = (next: { input: number | null; output: number | null }) => {
    if (next.input !== null && next.output !== null) {
      setPartial(null);
      props.onChange({ input: next.input, output: next.output, as_of: new Date().toISOString().slice(0, 10) });
    } else if (next.input === null && next.output === null) {
      setPartial(null);
      props.onChange(null);
    } else {
      setPartial(next);
    }
  };
  return (
    <Space size={4} wrap style={{ margin: "2px 0" }}>
      <Typography.Text type="secondary">{t("價格（美元 / 百萬 tokens）")}</Typography.Text>
      <InputNumber aria-label={t("輸入價格")} placeholder={t("輸入")} prefix="$" min={0} step={0.01} style={{ width: 110 }} value={input} onChange={(v) => change({ input: v, output })} />
      <InputNumber aria-label={t("輸出價格")} placeholder={t("輸出")} prefix="$" min={0} step={0.01} style={{ width: 110 }} value={output} onChange={(v) => change({ input, output: v })} />
      {partial ? <Typography.Text type="warning">{t("輸入與輸出都要填")}</Typography.Text> : props.value && <Typography.Text type="secondary">{t("更新於 {0}", [props.value.as_of])}</Typography.Text>}
    </Space>
  );
}

const LIMITS_EXAMPLE = `{
  "temperature": { "min": 0, "max": 2 },
  "top_p": { "min": 0, "max": 1 },
  "reasoning_effort": ["none", "low", "medium", "high"],
  "verbosity": ["low", "medium", "high"],
  "sampling_efforts": ["none"],
  "always": { "temperature": [1], "top_p": [0, 0.98] }
}`;

/** The measured limits of one model as JSON; an invalid text is reported and never replaces the saved value. */
function LimitsField(props: { value: ModelLimits | null | undefined; onChange: (limits: ModelLimits | null) => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = draft ?? (props.value ? JSON.stringify(props.value, null, 2) : "");
  return (
    <div style={{ margin: "2px 0 6px" }}>
      <Button size="small" type="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {props.value ? t("參數限制：已設定") : t("參數限制：未設定")}
      </Button>
      {open && (
        <div style={{ maxWidth: 560 }}>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 4 }}>
            {t("這個模型接受的參數範圍，由 scripts/probe-model-limits.py 實測得出。編輯器會依此限制欄位；留空代表不限制。null 表示模型不支援該參數。")}
          </Typography.Paragraph>
          <Input.TextArea
            aria-label={t("參數限制")}
            rows={6}
            value={shown}
            placeholder={LIMITS_EXAMPLE}
            status={error ? "error" : undefined}
            style={{ fontFamily: "monospace" }}
            onChange={(event) => {
              const text = event.target.value;
              setDraft(text);
              try {
                props.onChange(text.trim() ? parseModelLimits(JSON.parse(text)) : null);
                setError(null);
              } catch (e) {
                setError(e instanceof SyntaxError ? t("不是有效的 JSON") : (e as Error).message);
              }
            }}
            onBlur={() => { if (!error) setDraft(null); }}
          />
          {error && <Typography.Text type="danger">{error}</Typography.Text>}
        </div>
      )}
    </div>
  );
}

type RegistryDirectory = { candidates: Candidate[]; organizations: string[]; unavailable: boolean };

/** Studio holds its own organizations and projects; the RCSL registry only supplies what can be added. */
function Directory(props: Props) {
  const { t } = useI18n();
  const act = useAction();
  const { message } = App.useApp();
  const phone = useMediaQuery(PHONE_QUERY);
  const [registry, setRegistry] = useState<RegistryDirectory | null>(null);
  const [projectForm] = Form.useForm<{ candidate: string; organizationId: string }>();
  const [organizationForm] = Form.useForm<{ name: string; id: string }>();
  const [busy, setBusy] = useState<"project" | "organization" | null>(null);
  // What is added changes the list (a project drops out, an organization becomes a suggestion), so it is read again.
  const signature = `${props.organizations.length}/${props.projects.length}`;

  useEffect(() => {
    let current = true;
    fetch("/api/admin/registry-directory", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<RegistryDirectory>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        if (current) setRegistry(data);
      })
      .catch(() => {
        if (current) setRegistry({ candidates: [], organizations: [], unavailable: true });
      });
    return () => {
      current = false;
    };
  }, [signature]);

  // A candidate is told apart by its registry names, never by its position: the list is replaced when it is read again.
  const candidateKey = (c: Candidate) => `${c.organization}\n${c.project}`;
  const candidates = new Map((registry?.candidates ?? []).map((c) => [candidateKey(c), c]));
  const dropdown = { popupMatchSelectWidth: phone ? true : 480, classNames: { popup: { root: "admin-scope-dropdown" } } } as const;
  const inactive = props.projects.filter((p) => !p.active).length;
  return (
    <div className={styles.stack}>
      <p>
        {t("目前有 {0} 個組織、{1} 個專案。", [props.organizations.length, props.projects.length])} {inactive > 0 && t("（其中 {0} 個已停用）", [inactive])}
      </p>
      <Card size="small" title={t("加入專案")} className={styles.card}>
        <Typography.Paragraph type="secondary" className={styles.formHint}>
          {t("從 RCSL 登錄表選擇專案，系統會用該專案的 key 向 OpenAI 查出專案 ID。專案名稱沿用登錄表的名稱，agent.rcsl.online 與 Logs 都以這個名稱找專案。")}
        </Typography.Paragraph>
        {registry?.unavailable && <Alert type="warning" showIcon style={{ marginBottom: 8 }} title={t("無法讀取 RCSL 登錄表，暫時不能加入。")} />}
        <Form
          className={styles.form}
          form={projectForm}
          layout="inline"
          size="small"
          onValuesChange={(changed) => {
            if (changed.candidate !== undefined) projectForm.setFieldValue("organizationId", candidates.get(changed.candidate)?.suggestedOrganizationId ?? undefined);
          }}
          onFinish={async (values) => {
            const picked = candidates.get(values.candidate);
            if (!picked) {
              message.error(t("請選擇專案"));
              return;
            }
            setBusy("project");
            try {
              const r = await act(addProjectAction({ organizationId: values.organizationId, registryOrganization: picked.organization, registryProject: picked.project }));
              if (r.ok && r.data) {
                if (r.data.status === "created") message.success(t("已加入專案「{0}」", [r.data.name]));
                else if (r.data.status === "reactivated") message.success(t("已重新啟用專案「{0}」", [r.data.name]));
                else message.info(t("專案已存在：「{0}」", [r.data.name]));
                projectForm.resetFields();
              }
            } finally {
              setBusy(null);
            }
          }}
        >
          <Form.Item name="candidate" className={styles.scope} rules={[{ required: true, message: t("請選擇專案") }]}>
            <Select
              aria-label={t("選擇登錄表中的專案")}
              placeholder={t("選擇登錄表中的專案")}
              loading={registry === null}
              showSearch={{ optionFilterProp: "label" }}
              {...dropdown}
              options={[...candidates].map(([value, c]) => ({ value, label: `${c.organization} / ${c.project}` }))}
            />
          </Form.Item>
          <Form.Item name="organizationId" className={styles.field} rules={[{ required: true, message: t("請選擇組織") }]}>
            <Select
              aria-label={t("加入到組織")}
              placeholder={t("加入到組織")}
              showSearch={{ optionFilterProp: "label" }}
              options={props.organizations.map((o) => ({ value: o.id, label: o.name }))}
            />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy === "project"}>{t("加入")}</Button>
        </Form>
      </Card>
      <Card size="small" title={t("加入組織")} className={styles.card}>
        <Typography.Paragraph type="secondary" className={styles.formHint}>
          {t("這裡只能加入登錄表已有的組織，名稱才會和 agent.rcsl.online 與 Logs 使用的一致。全新的組織請到「專案金鑰」分頁，按「新增金鑰」並選「建立新組織」。組織 ID（org-…）可在 OpenAI 的組織設定頁複製。")}
        </Typography.Paragraph>
        <Form
          className={styles.form}
          form={organizationForm}
          layout="inline"
          size="small"
          onFinish={async (values) => {
            setBusy("organization");
            try {
              const r = await act(addOrganizationAction(values), t("已加入組織"));
              if (r.ok) organizationForm.resetFields();
            } finally {
              setBusy(null);
            }
          }}
        >
          <Form.Item name="name" className={styles.scope} rules={[{ required: true, message: t("必填") }]}>
            <Select
              aria-label={t("登錄表中的組織")}
              placeholder={t("登錄表中的組織")}
              loading={registry === null}
              showSearch={{ optionFilterProp: "label" }}
              {...dropdown}
              options={(registry?.organizations ?? []).map((name) => ({ value: name, label: name }))}
            />
          </Form.Item>
          <Form.Item name="id" className={styles.field} rules={[{ required: true, message: t("必填") }]}>
            <Input aria-label={t("組織 ID（org-…）")} placeholder={t("組織 ID（org-…）")} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy === "organization"}>{t("加入")}</Button>
        </Form>
      </Card>
    </div>
  );
}

function Audit(props: Props) {
  const { t, locale } = useI18n();
  return (
    <Table
      scroll={{ x: "max-content" }}
      rowKey="id"
      size="small"
      dataSource={props.audit}
      pagination={{ pageSize: 50 }}
      columns={[
        { title: t("時間"), width: 170, render: (_, a) => time(a.createdAt, locale) },
        { title: t("操作者"), dataIndex: "actor", width: 220 },
        { title: t("動作"), dataIndex: "action", width: 180 },
        {
          title: t("對象"),
          render: (_, a) => (a.targetType === "agent" ? <Link href={`/agents/${a.targetId}`}>{a.targetId}</Link> : `${a.targetType}: ${a.targetId}`),
        },
        { title: t("內容"), render: (_, a) => (a.detail ? <code style={{ fontSize: 12 }}>{JSON.stringify(a.detail)}</code> : null) },
      ]}
    />
  );
}
