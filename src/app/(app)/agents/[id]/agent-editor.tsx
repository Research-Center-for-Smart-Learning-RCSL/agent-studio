"use client";
import { formatTaipei } from "@/lib/format-time";
import { runtimeFunctionNames, runtimeFunctions } from "@/lib/runtime-functions";
import { useI18n } from "@/lib/i18n-client";
import { modelWarning, startsInManualMode, type ModelPreset } from "@/lib/models";
import { hasLocalShell } from "@/lib/tool-warnings";
import { DirectoryRobot } from "../../directory-robot";
import { readDirectoryView } from "../../directory-view";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { leaveTarget } from "@/lib/leave-guard";
import Editor from "@monaco-editor/react";
import { CloudUploadOutlined, CopyOutlined, DiffOutlined, ExclamationCircleOutlined, FileTextOutlined, FullscreenOutlined } from "@ant-design/icons";
import { Alert, App, Button, Card, Checkbox, Col, Collapse, Dropdown, Flex, Form, Input, InputNumber, Modal, Popconfirm, Popover, Row, Select, Space, Switch, Tabs, Tag, Typography } from "antd";
import type { AgentSettings, InstructionMessage } from "@/db/schema";
import { attachmentNames, maxToolFiles, maxToolUploadBytes, maxToolUploadCount, readToolJson, toolAttachments, toolFileId, toolVectorStoreId, withAttachmentNames, type ToolUploadAttachment } from "@/lib/tool-attachments";
import { maxToolSkills, toolSkillId, toolSkills } from "@/lib/tool-skills";
import { SkillManager, SkillVersionSelect, type Skill } from "./skill-manager";
import { removedAny, type RemovedResources as RemovedResourcesList } from "@/lib/agent-copy-tools";
import { checkSettingsAction, copyAgentAction, publishVersionAction, saveVersionAction, setArchivedAction, updateAgentMetaAction } from "../../../actions";
import type { SettingsCheck } from "@/lib/settings-check-result";
import { formatPrice, pricingPageUrl } from "@/lib/model-price";
import { settleSkill } from "@/lib/skill-settle";
import { applyLimits, availability, fixedValues, limitViolations, limitsOf, problemWith, rangeText, type Availability, type Change, type Field } from "@/lib/model-limits";

export type ToolTemplate = { key: string; tool: Record<string, unknown> };

type VersionMeta = {
  version: number;
  model: string;
  note: string;
  createdBy: string | null;
  source: string;
  createdAt: string;
};

type Draft = {
  model: string;
  instructions: InstructionMessage[];
  tools: Record<string, unknown>[];
  settings: AgentSettings;
};

const SETTINGS_WARNING_KEY = "studio.settingsWarning";
/** Publishing waits this long for the check before moving on; a slow check must not hold the editor. */
const SETTINGS_CHECK_WAIT_MS = 8000;

const EMPTY: Draft = { model: "", instructions: [{ role: "developer", content: "" }], tools: [], settings: {} };

function toolLabel(tool: Record<string, unknown>): string {
  const type = String(tool.type);
  const name = (tool.name ?? tool.server_label) as string | undefined;
  return name ? `${name} (${type})` : type;
}

export function AgentEditor(props: {
  userEmail: string;
  logsEnabled: boolean;
  /** The recent-use line; it streams in, so the editor does not wait for Logs. */
  usageSlot: ReactNode;
  agent: {
    id: string;
    name: string;
    description: string;
    projectId: string;
    projectName: string;
    organizationName: string;
    publishedVersion: number | null;
    archived: boolean;
  };
  versions: VersionMeta[];
  selected: (Draft & { version: number }) | null;
  canEdit: boolean;
  copyProjects: { id: string; name: string; organizationName: string }[];
  toolTemplates: ToolTemplate[];
  modelPresets: ModelPreset[];
  canUploadToolFiles: boolean;
  canCheckSettings: boolean;
}) {
  return (
    <App>
      <EditorInner {...props} />
    </App>
  );
}

function EditorInner(props: Parameters<typeof AgentEditor>[0]) {
  const { t, error } = useI18n();
  const router = useRouter();
  const { message, modal } = App.useApp();
  useEffect(() => {
    try {
      const warning = sessionStorage.getItem(SETTINGS_WARNING_KEY);
      if (!warning) return;
      sessionStorage.removeItem(SETTINGS_WARNING_KEY);
      message.warning(warning, 12);
    } catch { /* storage can be unavailable */ }
  }, [message]);
  const settingsCardRef = useRef<HTMLDivElement>(null);
  const versionPanelRef = useRef<HTMLDivElement>(null);
  const [instructionsHeight, setInstructionsHeight] = useState<number | null>(null);
  const base: Draft = useMemo(() => {
    const b = props.selected ?? EMPTY;
    // Imported prompts can have no instructions; give the editor one empty message.
    return b.instructions.length ? b : { ...b, instructions: [{ role: "developer", content: "" }] };
  }, [props.selected]);
  const [draft, setDraft] = useState<Draft>(() => structuredClone(base));
  const [note, setNote] = useState("");
  // On a phone the note is behind a button, which keeps the save bar to one row of controls.
  const [noteOpen, setNoteOpen] = useState(false);
  // The in-app link a click was about to follow while the draft is unsaved.
  const [leaving, setLeaving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [instructionsFullscreen, setInstructionsFullscreen] = useState(false);
  const [activeTab, setActiveTab] = useState("instructions");
  const editorPageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const updateHeight = () => {
      if (window.innerWidth < 992) return;
      const versionCard = versionPanelRef.current?.querySelector<HTMLElement>(".version-history-card");
      const monaco = settingsCardRef.current?.querySelector<HTMLElement>(".instructions-monaco");
      if (!versionCard || !monaco) return;
      const height = Math.floor(versionCard.getBoundingClientRect().bottom - monaco.getBoundingClientRect().top - 1);
      if (height > 240) {
        const minimumHeight = 520;
        const nextHeight = Math.max(minimumHeight, height);
        setInstructionsHeight((current) => current === nextHeight ? current : nextHeight);
      }
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    if (versionPanelRef.current) observer.observe(versionPanelRef.current);
    if (settingsCardRef.current) observer.observe(settingsCardRef.current);
    const mutations = new MutationObserver(updateHeight);
    if (settingsCardRef.current) mutations.observe(settingsCardRef.current, { childList: true, subtree: true });
    window.addEventListener("resize", updateHeight);
    return () => {
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", updateHeight);
    };
  }, [props.versions.length]);
  const saveBarRef = useRef<HTMLDivElement>(null);
  const portalReady = useSyncExternalStore(() => () => {}, () => true, () => false);
  const readOnly = !props.canEdit;
  // Discarding edits remounts the model field, whose manual-entry flag is local state.
  const [resetCount, setResetCount] = useState(0);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(base), [draft, base]);
  const outOfLimits = limitViolations(draft.settings, limitsOf(draft.model, props.modelPresets), draft.model).length > 0;

  useEffect(() => {
    document.body.classList.toggle("instructions-fullscreen-open", instructionsFullscreen);
    return () => document.body.classList.remove("instructions-fullscreen-open");
  }, [instructionsFullscreen]);

  useEffect(() => {
    const page = editorPageRef.current;
    const saveBar = saveBarRef.current;
    if (!page || !saveBar || readOnly) return;

    const updateReservedSpace = () => {
      const bottomOffset = window.matchMedia("(max-width: 640px)").matches ? 8 : 12;
      page.style.setProperty(
        "--editor-savebar-reserved-space",
        `${Math.ceil(saveBar.getBoundingClientRect().height + bottomOffset + 12)}px`,
      );
    };
    updateReservedSpace();
    const observer = new ResizeObserver(updateReservedSpace);
    observer.observe(saveBar);
    window.addEventListener("resize", updateReservedSpace);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateReservedSpace);
      page.style.removeProperty("--editor-savebar-reserved-space");
    };
  }, [dirty, instructionsFullscreen, portalReady, readOnly]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // A link to another page would drop the draft, so it asks first; reload and close are covered by beforeunload above.
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.closest(".ant-modal-root")) return;
      const to = leaveTarget({
        href: anchor.getAttribute("href"),
        target: anchor.getAttribute("target"),
        download: anchor.hasAttribute("download"),
        button: event.button,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
      }, window.location);
      if (!to) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving(to);
    };
    document.addEventListener("click", guard, true);
    return () => document.removeEventListener("click", guard, true);
  }, [dirty]);

  const latest = props.versions[0]?.version;
  const viewingOld = !readOnly && props.selected && latest !== undefined && props.selected.version !== latest;
  async function save(publish: boolean, leaveTo?: string) {
    setBusy(true);
    const result = await saveVersionAction(props.agent.id, { ...draft, note }, publish);
    setBusy(false);
    if (!result.ok) {
      message.error(error(result.error));
      return;
    }
    message.success(publish ? t("已儲存並發布 v{0}", [result.data]) : t("已儲存 v{0}", [result.data]));
    // The version is already saved and published; a refusal is only worth a warning, never a rollback. Publishing
    // opens the new version, which remounts this editor and its message holder, so the warning waits for the new one.
    if (publish && !leaveTo && props.canCheckSettings) {
      setBusy(true);
      const checked = await Promise.race([
        checkSettingsAction(props.agent.id, { model: draft.model, settings: draft.settings }).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), SETTINGS_CHECK_WAIT_MS)),
      ]);
      setBusy(false);
      if (checked?.ok && checked.data?.state === "refused") {
        try { sessionStorage.setItem(SETTINGS_WARNING_KEY, t("已發布，但 OpenAI 拒絕了這組設定：{0}", [checked.data.message])); } catch { /* the warning is a courtesy */ }
      }
    }
    setNote("");
    setLeaving(null);
    router.push(leaveTo ?? `/agents/${props.agent.id}?v=${result.data}`);
    router.refresh();
  }

  const saveBar = !readOnly && dirty && !instructionsFullscreen && portalReady ? createPortal(
    <Card ref={saveBarRef} className={`editor-save-bar${dirty ? " is-dirty" : ""}${noteOpen || note ? " is-note-open" : ""}`} size="small">
      <div className="editor-save-status"><Typography.Text strong type="warning" role="status">● {t("有未儲存的修改")}</Typography.Text></div>
      <div className="editor-save-controls">
        <Input aria-label={t("版本備註（選填）")} placeholder={t("版本備註（選填）")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        {outOfLimits && <Typography.Text type="danger" role="alert">{t("有設定超出模型允許的範圍，請先修正")}</Typography.Text>}
        <Button size="small" loading={busy} disabled={!draft.model.trim() || outOfLimits} onClick={() => save(false)}>{t("儲存為新版本")}</Button>
        <Button size="small" type="primary" loading={busy} disabled={!draft.model.trim() || outOfLimits} onClick={() => save(true)}>{t("儲存並發布")}</Button>
        <Button size="small" type="link" className="editor-save-note-toggle" aria-expanded={noteOpen || Boolean(note)} onClick={() => setNoteOpen((open) => !open)}>{t("備註")}</Button>
        <Button size="small" type="link" onClick={() => { setDraft(structuredClone(base)); setResetCount((n) => n + 1); }}>{t("還原")}</Button>
      </div>
    </Card>,
    document.body,
  ) : null;

  function openVersion(version: number) {
    const go = () => router.push(`/agents/${props.agent.id}?v=${version}`);
    if (!dirty) return go();
    modal.confirm({ title: t("放棄未儲存的修改？"), okText: t("放棄並切換"), cancelText: t("取消"), onOk: go });
  }

  return (
    <Row ref={editorPageRef} gutter={24} className={`agent-editor-page${readOnly ? " is-readonly" : ""}${!dirty ? " is-clean" : ""}`}>
      <Col xs={24} lg={17} className={`agent-editor-settings-col${activeTab === "instructions" ? " is-instructions-active" : ""}`}>
        <Header
          agent={props.agent}
          canEdit={props.canEdit}
          userEmail={props.userEmail}
          logsEnabled={props.logsEnabled}
          usageSlot={props.usageSlot}
          copyProjects={props.copyProjects}
          version={props.selected?.version}
          dirty={dirty}
          versionCount={props.versions.length}
        />
        {readOnly && <Alert style={{ marginBottom: 16 }} type="info" title={t("你對這個專案只有檢視權限。")} />}
        {viewingOld && (
          <Alert
            style={{ marginBottom: 16 }}
            type="warning"
            title={t("正在檢視 v{0}，不是最新版本。儲存後會成為新的 v{1}。", [props.selected!.version, latest! + 1])}
          />
        )}
        <Card ref={settingsCardRef} className="agent-editor-settings-card">
          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            tabBarExtraContent={activeTab === "instructions" ? <InstructionsToolbar value={draft.instructions} readOnly={readOnly} onChange={(instructions) => setDraft({ ...draft, instructions })} onFullscreenChange={setInstructionsFullscreen} /> : null}
            items={[
              {
                key: "instructions",
                label: "Instructions",
                children: (
                  <InstructionsEditor
                    value={draft.instructions}
                    readOnly={readOnly}
                    onChange={(instructions) => setDraft({ ...draft, instructions })}
                    fullscreen={instructionsFullscreen}
                    onFullscreenChange={setInstructionsFullscreen}
                    fillAvailableHeight={activeTab === "instructions"}
                    availableHeight={instructionsHeight ?? (activeTab === "instructions" ? 520 : null)}
                  />
                ),
              },
              {
                key: "model",
                label: t("模型與參數"),
                children: (
                  <ModelSettings
                    key={resetCount}
                    presets={props.modelPresets}
                    model={draft.model}
                    settings={draft.settings}
                    readOnly={readOnly}
                    onChange={(model, settings) => setDraft({ ...draft, model, settings })}
                    check={props.canCheckSettings ? async (model, settings) => {
                      const result = await checkSettingsAction(props.agent.id, { model, settings });
                      return result.ok && result.data ? result.data : { state: "unavailable", message: result.ok ? "" : result.error };
                    } : undefined}
                  />
                ),
              },
              {
                key: "tools",
                label: t("工具 ({0})", [draft.tools.length]),
                children: (
                  <ToolsEditor
                    agentId={props.agent.id}
                    canUpload={props.canUploadToolFiles}
                    tools={draft.tools}
                    readOnly={readOnly}
                    templates={props.toolTemplates}
                    onChange={(tools) => setDraft({ ...draft, tools })}
                  />
                ),
              },
            ]}
          />
        </Card>
      </Col>
      {saveBar}
      <Modal
        open={leaving !== null}
        title={t("放棄未儲存的修改？")}
        onCancel={() => setLeaving(null)}
        footer={(
          <div className="editor-leave-actions">
            <Button onClick={() => setLeaving(null)}>{t("繼續編輯")}</Button>
            <Button danger disabled={busy} onClick={() => { const to = leaving; setLeaving(null); if (to) router.push(to); }}>{t("放棄並離開")}</Button>
            <Button type="primary" loading={busy} disabled={!draft.model.trim() || outOfLimits} onClick={() => leaving && save(false, leaving)}>{t("儲存為新版本並離開")}</Button>
          </div>
        )}
      >
        {t("你有未儲存的修改，離開這一頁會捨棄它們。")}
      </Modal>
      <Col xs={24} lg={7} className="agent-editor-version-col">
        <div ref={versionPanelRef}>
        <VersionList
          agentId={props.agent.id}
          versions={props.versions}
          published={props.agent.publishedVersion}
          selected={props.selected?.version ?? null}
          canEdit={props.canEdit}
          onOpen={openVersion}
        />
        </div>
      </Col>
    </Row>
  );
}

function Header(props: Pick<Parameters<typeof AgentEditor>[0], "agent" | "canEdit" | "userEmail" | "logsEnabled" | "usageSlot" | "copyProjects"> & {
  version: number | undefined;
  dirty: boolean;
  versionCount: number;
}) {
  const { t, error } = useI18n();
  const router = useRouter();
  const { message } = App.useApp();
  const [editing, setEditing] = useState(false);
  const [copying, setCopying] = useState(false);
  const [archiveAsk, setArchiveAsk] = useState<{ id: string; name: string }[] | null>(null);
  const [alsoDelete, setAlsoDelete] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [form] = Form.useForm<{ name: string; description: string }>();

  async function archive(deleting: { id: string; name: string }[]) {
    setArchiving(true);
    try {
      const r = await setArchivedAction(props.agent.id, true);
      const failed: string[] = [];
      if (r.ok) {
        for (const skill of deleting) {
          const response = await fetch(`/api/agents/${encodeURIComponent(props.agent.id)}/skills/${encodeURIComponent(skill.id)}?guard=exclusive`, { method: "DELETE" }).catch(() => null);
          if (!response?.ok) failed.push(skill.name);
        }
      }
      if (!r.ok) message.error(error(r.error));
      else if (failed.length > 0) message.warning(t("已封存，但這些 skills 無法刪除：{0}", [failed.join("、")]));
      else if (deleting.length > 0) message.success(t("已封存，並刪除 {0} 個 skills", [deleting.length]));
      router.refresh();
    } finally {
      setArchiving(false);
      setArchiveAsk(null);
    }
  }

  return (
    <div className="agent-editor-heading">
      <Space wrap className="agent-breadcrumb">
        <Link
          className="agent-back-link"
          href="/"
          aria-label={t("返回 Agents")}
          title={t("返回 Agents")}
          onNavigate={(event) => {
            const view = readDirectoryView();
            if (view?.agentId !== props.agent.id || view.userEmail !== props.userEmail) return;
            event.preventDefault();
            router.push(view.includeArchived ? "/?archived=1" : "/", { scroll: false });
          }}
        >
          <span aria-hidden="true">←</span> {t("返回")}
        </Link>
        <Typography.Text type="secondary">{props.agent.organizationName} / {props.agent.projectName}</Typography.Text>
      </Space>
      <div className="agent-editor-title-row">
        <Space align="center" className="agent-editor-title-copy">
          <Typography.Title level={3} style={{ margin: 0 }}>
            {props.agent.name}
          </Typography.Title>
          {props.canEdit && <Button type="text" aria-label={t("編輯名稱與說明")} title={t("編輯名稱與說明")} onClick={() => { form.setFieldsValue({ name: props.agent.name, description: props.agent.description }); setEditing(true); }}>✎</Button>}
          {props.agent.archived && <Tag>{t("已封存")}</Tag>}
        </Space>
        <DirectoryRobot size="compact" variant="editor" />
        {(props.canEdit || props.copyProjects.length > 0) && (
          <Dropdown
            menu={{
              items: [
                ...(props.copyProjects.length ? [{ key: "copy", label: t("複製 Agent"), icon: <CopyOutlined /> }] : []),
                ...(props.canEdit ? [
                  { key: "meta", label: t("修改名稱與說明") },
                  { key: "archive", label: props.agent.archived ? t("取消封存") : t("封存（學生端不再列出）"), danger: !props.agent.archived },
                ] : []),
              ],
              onClick: async ({ key }) => {
                if (key === "meta") {
                  form.setFieldsValue({ name: props.agent.name, description: props.agent.description });
                  setEditing(true);
                } else if (key === "copy") {
                  setCopying(true);
                } else if (key === "archive" && !props.agent.archived) {
                  // Skills are shared by the project; only the ones no other agent attaches are offered for deletion.
                  const exclusive = await fetch(`/api/agents/${encodeURIComponent(props.agent.id)}/skills/exclusive`)
                    .then((response) => (response.ok ? response.json() as Promise<{ skills: { id: string; name: string }[] }> : { skills: [] }))
                    .catch(() => ({ skills: [] }));
                  if (exclusive.skills.length > 0) {
                    setAlsoDelete(false);
                    setArchiveAsk(exclusive.skills);
                  } else {
                    await archive([]);
                  }
                } else if (key === "archive") {
                  const r = await setArchivedAction(props.agent.id, false);
                  if (!r.ok) message.error(error(r.error));
                  router.refresh();
                }
              },
            }}
          >
            <Button>{t("更多")}</Button>
          </Dropdown>
        )}
      </div>
      <Space size={12} wrap>
        <Typography.Text copyable type="secondary" style={{ fontSize: 12 }}>
          {props.agent.id}
        </Typography.Text>
        {props.logsEnabled && (
          <Link href={`/logs?prompt=${encodeURIComponent(props.agent.id)}`} style={{ fontSize: 12 }}>
            {t("查看此 Agent 的 Logs")} <span aria-hidden="true">›</span>
          </Link>
        )}
        {/* On a phone the version history sits below the settings; this takes the reader there. */}
        <a className="agent-versions-link" href="#version-history">
          {t("版本")} ({props.versionCount}) <span aria-hidden="true">↓</span>
        </a>
      </Space>
      {props.usageSlot}
      {props.agent.description && <Typography.Paragraph style={{ marginTop: 8 }}>{props.agent.description}</Typography.Paragraph>}
      {copying && props.version !== undefined && (
        <CopyAgentModal
          agent={props.agent}
          version={props.version}
          projects={props.copyProjects}
          dirty={props.dirty}
          onClose={() => setCopying(false)}
        />
      )}
      <Modal
        open={archiveAsk !== null}
        title={t("封存這個 Agent")}
        okText={t("封存")}
        cancelText={t("取消")}
        okButtonProps={{ danger: alsoDelete }}
        confirmLoading={archiving}
        closable={!archiving}
        keyboard={!archiving}
        cancelButtonProps={{ disabled: archiving }}
        onCancel={() => { if (!archiving) setArchiveAsk(null); }}
        onOk={() => void archive(alsoDelete ? archiveAsk ?? [] : [])}
      >
        <Space orientation="vertical" size={8}>
          <Typography.Text>{t("這些 skills 只有這個 Agent 使用：{0}", [(archiveAsk ?? []).map((skill) => skill.name).join("、")])}</Typography.Text>
          <Checkbox checked={alsoDelete} disabled={archiving} onChange={(event) => setAlsoDelete(event.target.checked)}>
            {t("同時刪除這些 skills（無法復原，取消封存後這個 Agent 會失去它們）")}
          </Checkbox>
        </Space>
      </Modal>
      <Modal
        title={t("名稱與說明")}
        open={editing}
        onCancel={() => setEditing(false)}
        onOk={async () => {
          const values = await form.validateFields();
          const r = await updateAgentMetaAction(props.agent.id, values);
          if (!r.ok) return message.error(error(r.error));
          setEditing(false);
          router.refresh();
        }}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={t("名稱")} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="description" label={t("說明")}>
            <Input.TextArea rows={3} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

function RemovedResources(props: { removed: RemovedResourcesList }) {
  const { t } = useI18n();
  const groups = [
    [t("附加的檔案"), props.removed.files],
    [t("向量儲存庫（檔案搜尋）"), props.removed.searches],
    [t("Skills（ID）"), props.removed.skills],
    [t("容器（已改為自動建立新容器）"), props.removed.containers],
    [t("因此一併移除的工具"), props.removed.tools],
  ] as const;
  return (
    <Space orientation="vertical" size={8} style={{ width: "100%" }}>
      <Typography.Text>{t("OpenAI 的檔案、向量儲存庫與 Skills 屬於各自的專案，無法帶到另一個專案。以下項目已從新 Agent 移除，請在目的專案重新上傳或建立後，再儲存新版本。")}</Typography.Text>
      {groups.filter(([, items]) => items.length > 0).map(([label, items]) => (
        <div key={label}>
          <Typography.Text strong>{label}</Typography.Text>
          <ul style={{ margin: "4px 0 0", paddingInlineStart: 20 }}>{items.map((item) => <li key={item} style={{ wordBreak: "break-all" }}>{item}</li>)}</ul>
        </div>
      ))}
    </Space>
  );
}

function CopyAgentModal(props: {
  agent: Parameters<typeof AgentEditor>[0]["agent"];
  version: number;
  projects: Parameters<typeof AgentEditor>[0]["copyProjects"];
  dirty: boolean;
  onClose: () => void;
}) {
  const { t, error } = useI18n();
  const { message, modal } = App.useApp();
  const router = useRouter();
  const [target, setTarget] = useState(() => props.projects.find((project) => project.id === props.agent.projectId)?.id);
  const [pending, setPending] = useState(false);

  return (
    <Modal
      open
      title={t("複製 Agent")}
      okText={t("複製")}
      cancelText={t("取消")}
      confirmLoading={pending}
      closable={!pending}
      keyboard={!pending}
      cancelButtonProps={{ disabled: pending }}
      okButtonProps={{ disabled: !target }}
      onCancel={() => { if (!pending) props.onClose(); }}
      onOk={async () => {
        if (!target || pending) return;
        setPending(true);
        try {
          const result = await copyAgentAction(props.agent.id, props.version, target === props.agent.projectId ? undefined : target);
          if (!result.ok) {
            message.error(error(result.error));
            return;
          }
          message.success(t("已複製 Agent"));
          props.onClose();
          const { id, removed } = result.data!;
          const open = () => router.push(`/agents/${id}`);
          if (!removedAny(removed)) {
            open();
            return;
          }
          modal.warning({
            title: t("已複製，但移除了不屬於目的專案的項目"),
            content: <RemovedResources removed={removed} />,
            okText: t("前往新 Agent"),
            keyboard: false,
            onOk: open,
          });
        } catch {
          message.error(t("無法複製 Agent"));
        } finally {
          setPending(false);
        }
      }}
    >
      <Typography.Paragraph>{t("將已儲存的 v{0} 複製為新 Agent 的 v1。", [props.version])}</Typography.Paragraph>
      <Form layout="vertical">
        <Form.Item label={t("目的專案")} htmlFor="copy-agent-project">
          <Select
            id="copy-agent-project"
            value={target}
            onChange={setTarget}
            disabled={pending}
            options={props.projects.map((project) => ({
              value: project.id,
              label: `${project.organizationName} / ${project.name}`,
            }))}
          />
        </Form.Item>
      </Form>
      {target && target !== props.agent.projectId && (
        <Typography.Paragraph type="secondary">{t("跨專案複製時，附加的檔案、向量儲存庫與 Skills 不會帶過去，複製後會列出被移除的項目。")}</Typography.Paragraph>
      )}
      {props.dirty && <Alert type="warning" showIcon message={t("複製成功後會切換到新 Agent，離開時將捨棄未儲存的修改。")} />}
    </Modal>
  );
}

function InstructionsEditor(props: {
  value: InstructionMessage[];
  readOnly: boolean;
  onChange: (v: InstructionMessage[]) => void;
  fullscreen: boolean;
  onFullscreenChange: (open: boolean) => void;
  fillAvailableHeight: boolean;
  availableHeight: number | null;
}) {
  const { t } = useI18n();
  const multi = props.value.length > 1;
  const update = (i: number, patch: Partial<InstructionMessage>) =>
    props.onChange(props.value.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const editor = (message: InstructionMessage, onChange: (content: string) => void, height: string) => typeof message.content === "string" ? <div className="instructions-monaco" style={{ height, flex: "none" }}><Editor height={height} defaultLanguage="markdown" value={message.content} onChange={(content) => onChange(content ?? "")} options={{ readOnly: props.readOnly, wordWrap: "on", minimap: { enabled: false }, lineNumbers: "on", fontSize: 14, scrollBeyondLastLine: false, unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false } }} /></div> : <Alert type="warning" title={t("這段訊息含有圖片或檔案，將保留原格式。你可以匯入純文字取代它。")} description={<pre style={{ maxHeight: 200, overflow: "auto" }}>{JSON.stringify(message.content, null, 2)}</pre>} />;

  return <div className={`instructions-editor-body${multi ? " is-multi" : ""}`}>
    {multi && <Alert type="info" title={t("這個 agent 的訊息會保留原本的角色與順序送給模型。")} />}
    {props.value.map((message, index) => <div key={index} className="instructions-editor-message">
      {multi && <Space wrap style={{ marginBottom: 4 }}><Select size="small" value={message.role} disabled={props.readOnly} onChange={(role) => update(index, { role })} options={["developer", "system", "user", "assistant"].map((role) => ({ value: role, label: role }))} />{!props.readOnly && <Button size="small" danger type="link" onClick={() => props.onChange(props.value.filter((_, i) => i !== index))}>{t("刪除這段")}</Button>}</Space>}
      {editor(message, (content) => update(index, { content }), multi ? "40vh" : props.fillAvailableHeight ? props.availableHeight ? `${props.availableHeight}px` : "100%" : "65vh")}
    </div>)}
    {!props.readOnly && multi && <Button size="small" onClick={() => props.onChange([...props.value, { role: "developer", content: "" }])}>{t("新增一段")}</Button>}
    <Modal title={t("全螢幕編輯 Instructions")} open={props.fullscreen} width="96vw" zIndex={3000} style={{ maxWidth: "none", top: 12 }} styles={{ body: { height: "calc(100dvh - 140px)", padding: 0 } }} onCancel={() => props.onFullscreenChange(false)} footer={<Space wrap><Button onClick={() => downloadInstructions(props.value, "md")}>{t("匯出 Markdown")}</Button><Button onClick={() => downloadInstructions(props.value, "txt")}>{t("匯出 TXT")}</Button><Button type="primary" onClick={() => props.onFullscreenChange(false)}>{t("完成")}</Button></Space>}>
      <div className="instructions-fullscreen">{props.value.map((message, index) => <section key={index}>{multi && <Select value={message.role} disabled={props.readOnly} onChange={(role) => update(index, { role })} options={["developer", "system", "user", "assistant"].map((role) => ({ value: role, label: role }))} />}{editor(message, (content) => update(index, { content }), multi ? "32vh" : "calc(100dvh - 170px)")}</section>)}</div>
    </Modal>
  </div>;
}

function downloadInstructions(value: InstructionMessage[], format: "md" | "txt") {
  const multi = value.length > 1;
  const text = value.map((message) => {
    const content = typeof message.content === "string" ? message.content : JSON.stringify(message.content, null, 2);
    return format === "md" && multi ? `## ${message.role}\n\n${content}` : content;
  }).join(format === "md" && multi ? "\n\n---\n\n" : "\n\n");
  const blob = new Blob([text], { type: format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a"); link.href = url; link.download = `instructions.${format}`; link.click(); URL.revokeObjectURL(url);
}

function InstructionsToolbar(props: {
  value: InstructionMessage[];
  readOnly: boolean;
  onChange: (value: InstructionMessage[]) => void;
  onFullscreenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [pendingImport, setPendingImport] = useState<InstructionMessage[] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  async function importFile(file?: File) {
    if (!file) return;
    const text = await file.text();
    // Only treat a horizontal rule as an exported message boundary when the next
    // non-empty line is one of our explicit role headings. Preserve ordinary HRs.
    const sections = text.split(/^---\s*\r?\n(?=##\s+(?:developer|system|user|assistant)\s*$)/gim).map((part) => part.trim()).filter(Boolean);
    const messages: InstructionMessage[] = [];
    for (const section of sections) {
      const match = section.match(/^##\s+(developer|system|user|assistant)\s*\r?\n([\s\S]*)$/i);
      messages.push({ role: (match?.[1]?.toLowerCase() as InstructionMessage["role"]) ?? "developer", content: match ? match[2].trim() : section });
    }
    setPendingImport(messages.length ? messages : [{ role: "developer", content: "" }]);
  }
  return <div className="instructions-tab-actions">
    <Button type="text" shape="circle" icon={<FullscreenOutlined />} aria-label={props.readOnly ? t("全螢幕檢視") : t("全螢幕編輯")} title={props.readOnly ? t("全螢幕檢視") : t("全螢幕編輯")} onClick={() => props.onFullscreenChange(true)} />
    <Dropdown menu={{ items: [
      { key: "export-md", label: t("匯出 Markdown"), onClick: () => downloadInstructions(props.value, "md") },
      { key: "export-txt", label: t("匯出 TXT"), onClick: () => downloadInstructions(props.value, "txt") },
      ...(!props.readOnly ? [{ key: "import", label: t("匯入 MD／TXT"), onClick: () => fileInputRef.current?.click() }] : []),
    ] }}><Button type="text" shape="circle" icon={<FileTextOutlined />} aria-label={t("匯入／匯出")} title={t("匯入／匯出")} /></Dropdown>
    {!props.readOnly && <input ref={fileInputRef} hidden type="file" accept=".md,.markdown,.txt,text/plain,text/markdown" onChange={(event) => { void importFile(event.target.files?.[0]); event.target.value = ""; }} />}
    <Modal title={t("匯入 Instructions？")} open={pendingImport !== null} okText={t("取代內容")} cancelText={t("取消")} onCancel={() => setPendingImport(null)} onOk={() => { if (pendingImport) props.onChange(pendingImport); setPendingImport(null); }}><Typography.Paragraph>{t("匯入會取代目前所有 Instructions。Markdown 的 ## developer／system／user／assistant 標題會還原成訊息段落，其餘文字會匯入為 developer。")}</Typography.Paragraph></Modal>
  </div>;
}

const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"];
const MANUAL_MODEL = "__manual__";
const VERBOSITY = ["low", "medium", "high"];

/** The line under temperature or top_p: what the model and the chosen reasoning effort allow right now. */
function samplingHint(t: (key: string, args?: string[]) => string, a: Availability, fixed: number[], general: string) {
  const values = fixed.join("、");
  switch (a.state) {
    case "never": return fixed.length ? t("此模型只能填：{0}", [values]) : t("此模型不支援");
    case "needs-effort":
      return fixed.length
        ? t("推理強度為 {0} 時可填 {1}；其他情況只能填：{2}", [a.efforts.join("、"), rangeText(a.range), values])
        : t("只有推理強度為 {0} 時可調整", [a.efforts.join("、")]);
    case "free": return t("此模型允許範圍：{0}", [rangeText(a.range)]);
    case "unknown": return t("一般範圍：{0}", [general]);
  }
}

/** The input's own bounds: the full range when free, otherwise the span of the values still accepted. */
function samplingBounds(a: Availability, fixed: number[], general: { min: number; max: number }) {
  if (a.state === "free") return a.range;
  if ((a.state === "never" || a.state === "needs-effort") && fixed.length) return { min: Math.min(...fixed), max: Math.max(...fixed) };
  return general;
}

function choicesHint(t: (key: string, args?: string[]) => string, rule: string[] | null | undefined, fallback?: string) {
  if (rule === null) return t("此模型不支援");
  return rule ? t("此模型可選：{0}", [rule.join("、")]) : fallback;
}

function ModelSettings(props: {
  model: string;
  settings: AgentSettings;
  readOnly: boolean;
  presets: ModelPreset[];
  onChange: (model: string, settings: AgentSettings) => void;
  check?: (model: string, settings: AgentSettings) => Promise<SettingsCheck>;
}) {
  const { t, locale } = useI18n();
  const s = props.settings;
  const [checking, setChecking] = useState(false);
  // A verdict belongs to the settings it was given for, and stops showing once they change.
  const settingsKey = JSON.stringify([props.model, props.settings]);
  const [verdict, setVerdict] = useState<{ key: string; result: SettingsCheck } | null>(null);
  const checked = verdict?.key === settingsKey ? verdict.result : null;
  const reasoning = (s.reasoning ?? {}) as Record<string, unknown>;
  const text = (s.text ?? {}) as Record<string, unknown>;
  const set = (patch: Partial<AgentSettings>) => props.onChange(props.model, { ...s, ...patch });
  const [rawOpen, setRawOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [rawError, setRawError] = useState<string | null>(null);
  const { message } = App.useApp();
  const limits = limitsOf(props.model, props.presets);
  const problem = (field: Field) => problemWith(s, field, limits);
  const temperatureAvailability = availability("temperature", s, limits);
  const topPAvailability = availability("top_p", s, limits);
  const temperatureFixed = fixedValues("temperature", limits);
  const topPFixed = fixedValues("top_p", limits);
  // Disabled only when nothing at all can be entered; a locked setting that still takes its defaults stays editable.
  const lockedSampling = (a: Availability, fixed: number[], value: number | null | undefined) =>
    (a.state === "never" || a.state === "needs-effort") && fixed.length === 0 && value == null;
  const temperatureBounds = samplingBounds(temperatureAvailability, temperatureFixed, { min: 0, max: 2 });
  const topPBounds = samplingBounds(topPAvailability, topPFixed, { min: 0, max: 1 });
  const samplingHelp = (field: "temperature" | "top_p") => {
    const found = problem(field);
    if (!found) return undefined;
    return found === "effort"
      ? t("目前的值在此推理強度下不接受；請改填下方列出的值、清空，或把推理強度改為 {0}", [(limits?.sampling_efforts ?? []).join("、")])
      : t("目前的值此模型不接受，請改成範圍內的值或清空");
  };
  const describe = (change: Change) =>
    change.to === null ? t("{0} 已移除", [change.field]) : t("{0} 改為 {1}", [change.field, String(change.to)]);
  // A setting the new model rejects would only fail at the first chat, so it is removed or moved into range here.
  const switchModel = (model: string) => {
    const { settings, changes } = applyLimits(s, limitsOf(model, props.presets));
    props.onChange(model, settings);
    if (changes.length) message.info(t("已依 {0} 的限制調整設定：{1}", [model, changes.map(describe).join("；")]), 8);
  };
  // A new reasoning effort can take sampling settings with it (they are free only under some efforts).
  const commit = (next: AgentSettings) => {
    const { settings, changes } = applyLimits(next, limits);
    props.onChange(props.model, settings);
    if (changes.length) message.info(t("已依推理強度調整設定：{0}", [changes.map(describe).join("；")]), 8);
  };
  const [manual, setManual] = useState(() => startsInManualMode(props.model, props.presets));
  const selectValue = manual ? MANUAL_MODEL : props.model || undefined;
  const warning = modelWarning(props.model, props.presets);

  return (
    <Form layout="vertical" disabled={props.readOnly} style={{ maxWidth: 560 }}>
      <Form.Item
        label={t("模型")}
        htmlFor="agent-model"
        required
        extra={
          <a href={pricingPageUrl(locale)} target="_blank" rel="noopener noreferrer">
            {t("查看各模型價格")}
          </a>
        }
      >
        <Select
          id="agent-model"
          aria-label={t("模型")}
          placeholder={t("選擇模型")}
          value={selectValue}
          options={[
            ...props.presets.map((p) => ({ value: p.model, label: p.model, price: p.price ? formatPrice(p.price) : null })),
            { value: MANUAL_MODEL, label: t("其他模型（手動輸入）"), price: null },
          ]}
          optionRender={(option) => (
            <Flex justify="space-between" gap={12}>
              <span>{option.label}</span>
              {option.data.price && <Typography.Text type="secondary">{option.data.price}</Typography.Text>}
            </Flex>
          )}
          onChange={(value) => {
            if (value === MANUAL_MODEL) {
              // Start from an empty field: keeping a preset's ID would leave its cost warning showing.
              if (!manual) props.onChange("", s);
              setManual(true);
              return;
            }
            setManual(false);
            switchModel(value);
          }}
        />
        {manual && (
          <Input
            aria-label={t("模型 ID")}
            placeholder={t("輸入模型 ID")}
            value={props.model}
            onChange={(event) => switchModel(event.target.value)}
            style={{ marginTop: 8 }}
          />
        )}
        {warning && (
          <Alert
            type="warning"
            showIcon
            style={{ marginTop: 8 }}
            title={warning === "costly" ? t("這個模型的費用可能較高，請確認用量後再使用。") : t("這個模型不在預設清單內，費用與是否可用未經確認，請自行確認。")}
          />
        )}
      </Form.Item>
      {props.check && (
        <Form.Item style={{ marginTop: -8 }}>
          <Button
            size="small"
            loading={checking}
            disabled={!props.model.trim()}
            onClick={async () => {
              setChecking(true);
              const key = settingsKey;
              try {
                setVerdict({ key, result: await props.check!(props.model, s) });
              } catch {
                setVerdict({ key, result: { state: "unavailable", message: "" } });
              } finally {
                setChecking(false);
              }
            }}
          >{t("測試這組設定")}</Button>
          <Typography.Text type="secondary" style={{ marginLeft: 8 }}>{t("送出一個極小的請求給 OpenAI，確認模型接受這些設定")}</Typography.Text>
          {checked?.state === "ok" && <Alert type="success" showIcon style={{ marginTop: 8 }} title={t("OpenAI 接受這組設定")} />}
          {checked?.state === "refused" && <Alert type="error" showIcon style={{ marginTop: 8 }} title={t("OpenAI 拒絕了這組設定")} description={checked.message} />}
          {checked?.state === "unavailable" && <Alert type="warning" showIcon style={{ marginTop: 8 }} title={t("無法完成測試，這不代表設定有問題")} description={checked.message} />}
        </Form.Item>
      )}
      <Row gutter={16}>
        <Col span={12}>
          <Form.Item
            label={t("推理強度 (reasoning.effort)")}
            extra={choicesHint(t, limits?.reasoning_effort, t("只有推理模型適用"))}
            validateStatus={problem("reasoning.effort") ? "error" : undefined}
            help={problem("reasoning.effort") ? t("目前的值此模型不接受，請改選或清除") : undefined}
          >
            <Select
              allowClear
              disabled={limits?.reasoning_effort === null && reasoning.effort === undefined}
              value={reasoning.effort as string | undefined}
              options={(limits?.reasoning_effort ?? EFFORTS).map((e) => ({ value: e, label: e }))}
              onChange={(effort) => {
                const next = { ...reasoning };
                if (effort) next.effort = effort;
                else delete next.effort;
                commit({ ...s, reasoning: Object.keys(next).length ? next : null });
              }}
            />
          </Form.Item>
        </Col>
        <Col span={12}>
          <Form.Item
            label={t("回覆詳細程度 (text.verbosity)")}
            extra={choicesHint(t, limits?.verbosity)}
            validateStatus={problem("text.verbosity") ? "error" : undefined}
            help={problem("text.verbosity") ? t("目前的值此模型不接受，請改選或清除") : undefined}
          >
            <Select
              allowClear
              disabled={limits?.verbosity === null && text.verbosity === undefined}
              value={text.verbosity as string | undefined}
              options={(limits?.verbosity ?? VERBOSITY).map((e) => ({ value: e, label: e }))}
              onChange={(verbosity) => {
                const next = { ...text };
                if (verbosity) next.verbosity = verbosity;
                else delete next.verbosity;
                set({ text: Object.keys(next).length ? next : null });
              }}
            />
          </Form.Item>
        </Col>
        <Col span={8}>
          <Form.Item
            label="temperature"
            extra={samplingHint(t, temperatureAvailability, temperatureFixed, "0 – 2")}
            validateStatus={problem("temperature") ? "error" : undefined}
            help={samplingHelp("temperature")}
          >
            <InputNumber
              min={temperatureBounds.min}
              max={temperatureBounds.max}
              step={0.1}
              disabled={lockedSampling(temperatureAvailability, temperatureFixed, s.temperature)}
              value={s.temperature ?? null}
              onChange={(v) => set({ temperature: v })}
              style={{ width: "100%" }}
            />
          </Form.Item>
        </Col>
        <Col span={8}>
          <Form.Item
            label="top_p"
            extra={samplingHint(t, topPAvailability, topPFixed, "0 – 1")}
            validateStatus={problem("top_p") ? "error" : undefined}
            help={samplingHelp("top_p")}
          >
            <InputNumber
              min={topPBounds.min}
              max={topPBounds.max}
              step={0.01}
              disabled={lockedSampling(topPAvailability, topPFixed, s.top_p)}
              value={s.top_p ?? null}
              onChange={(v) => set({ top_p: v })}
              style={{ width: "100%" }}
            />
          </Form.Item>
        </Col>
        <Col span={8}>
          <Form.Item label={t("最大輸出 tokens")} extra={t("最少 16")}>
            <InputNumber min={16} step={256} value={s.max_output_tokens ?? null} onChange={(v) => set({ max_output_tokens: v })} style={{ width: "100%" }} />
          </Form.Item>
        </Col>
      </Row>
      <Collapse
        size="small"
        activeKey={rawOpen ? ["raw"] : []}
        onChange={(keys) => {
          const open = keys.includes("raw");
          setRawOpen(open);
          if (open) {
            setRaw(JSON.stringify(s, null, 2));
            setRawError(null);
          }
        }}
        items={[
          {
            key: "raw",
            label: t("進階：以 JSON 編輯模型參數"),
            children: (
              <>
                <div style={{ border: "1px solid #e5e7eb" }}>
                  <Editor
                    height="260px"
                    defaultLanguage="json"
                    value={raw}
                    onChange={(v) => {
                      setRaw(v ?? "");
                      try {
                        const parsed = JSON.parse(v ?? "");
                        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(t("必須是物件"));
                        setRawError(null);
                        props.onChange(props.model, parsed);
                      } catch (e) {
                        setRawError((e as Error).message);
                      }
                    }}
                    options={{ readOnly: props.readOnly, minimap: { enabled: false }, fontSize: 13 }}
                  />
                </div>
                {rawError && <Typography.Text type="danger">{rawError}</Typography.Text>}
              </>
            ),
          },
        ]}
      />
    </Form>
  );
}

// A proxy can answer with an HTML error page, so a body that is not JSON is not an error to show.
async function readJson<T>(response: Response): Promise<Partial<T>> {
  return response.json().catch(() => ({})) as Promise<Partial<T>>;
}

// Statuses that retrying cannot fix: waiting out the deadline would only hide them.
const permanentStatuses = new Set([401, 403, 404, 409, 503]);

async function waitForSearchIndex(endpoint: string, id: string) {
  const query = new URLSearchParams({ store: id });
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const response = await fetch(`${endpoint}?${query}`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (!response) continue;
    const result = await readJson<{ status: string; error: string }>(response);
    if (response.ok && (result.status === "ready" || result.status === "failed")) return result.status;
    if (permanentStatuses.has(response.status)) throw new Error(result.error || "暫時無法確認檔案索引，請稍後再試");
  }
  return "indexing";
}

function ToolsEditor(props: {
  agentId: string;
  canUpload: boolean;
  tools: Record<string, unknown>[];
  readOnly: boolean;
  templates: ToolTemplate[];
  onChange: (tools: Record<string, unknown>[]) => void;
}) {
  const { t, rich, error: translateUploadError } = useI18n();
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [text, setText] = useState("");
  const [uploadStatus, setUploadStatus] = useState<"uploading" | "indexing" | null>(null);
  const [pendingIndex, setPendingIndex] = useState<ToolUploadAttachment>();
  const uploading = uploadStatus !== null;
  const { message } = App.useApp();
  const { tool, error } = useMemo(() => {
    if (editing === null) return {};
    try {
      return { tool: readToolJson(text) };
    } catch (issue) {
      return { error: (issue as Error).message };
    }
  }, [editing, text]);
  const attachments = tool ? toolAttachments(tool) : null;
  const skills = tool ? toolSkills(tool) : null;
  const [projectSkills, setProjectSkills] = useState<Skill[] | null>(null);
  const [skillsError, setSkillsError] = useState<string>();
  const [managerOpen, setManagerOpen] = useState(false);
  const isFile = attachments?.kind === "file";
  const needsVectorStore = attachments?.kind === "vectorStore" && attachments.refs.length === 0;
  const names = tool ? attachmentNames(tool) : {};
  const endpoint = `/api/agents/${encodeURIComponent(props.agentId)}/tool-files`;

  const skillsEndpoint = `/api/agents/${encodeURIComponent(props.agentId)}/skills`;
  const wantsSkillList = editing !== null && !!skills && props.canUpload;
  useEffect(() => {
    if (!wantsSkillList || projectSkills) return;
    const controller = new AbortController();
    (async () => {
      try {
        const response = await fetch(skillsEndpoint, { signal: controller.signal });
        const result = await readJson<{ skills: Skill[]; error: string }>(response);
        if (!response.ok || !Array.isArray(result.skills)) throw new Error(result.error || "暫時無法讀取專案的 skills，仍可手動輸入 skill ID");
        setProjectSkills(result.skills.map((skill) => settleSkill(skill)));
        setSkillsError(undefined);
      } catch (issue) {
        if (controller.signal.aborted) return;
        setSkillsError(issue instanceof Error ? issue.message : "暫時無法讀取專案的 skills，仍可手動輸入 skill ID");
      }
    })();
    return () => controller.abort();
  }, [wantsSkillList, projectSkills, skillsEndpoint]);

  function open(index: number | "new", tool: Record<string, unknown>) {
    setEditing(index);
    setText(JSON.stringify(tool, null, 2));
    setPendingIndex(undefined);
  }

  function addUploads(uploads: ToolUploadAttachment[]) {
    if (!attachments) return;
    const refs = [...new Set([...attachments.refs, ...uploads.map(({ id }) => id)])];
    const uploadedNames = Object.fromEntries(uploads.map(({ id, names }) => [id, names]));
    setText(JSON.stringify(withAttachmentNames(attachments.apply(refs), refs, { ...names, ...uploadedNames }), null, 2));
    message.success(t("已加入 {0} 個檔案", [uploads.reduce((count, item) => count + item.names.length, 0)]));
  }

  async function checkIndex(attachment: ToolUploadAttachment) {
    setPendingIndex(attachment);
    setUploadStatus("indexing");
    try {
      const status = await waitForSearchIndex(endpoint, attachment.id);
      if (status === "indexing") {
        message.info(t("檔案仍在建立索引，可以重新檢查進度。"));
        return;
      }
      setPendingIndex(undefined);
      if (status === "ready") addUploads([attachment]);
      else message.error(t("檔案無法建立索引，請確認格式後再上傳。"));
    } catch (issue) {
      // The index cannot be checked, so keeping the pending state would only offer a check that fails again.
      setPendingIndex(undefined);
      message.error(issue instanceof Error ? translateUploadError(issue.message) : t("暫時無法確認檔案索引，請稍後再試"));
    } finally {
      setUploadStatus(null);
    }
  }

  async function upload(files: File[]) {
    if (!attachments || uploading || pendingIndex || !files.length) return;
    if (files.length > maxToolUploadCount || files.some((file) => !file.size) ||
        files.reduce((total, file) => total + file.size, 0) > maxToolUploadBytes) {
      message.error(t("每次可上傳 1 至 {0} 個非空白檔案，總大小上限為 10 MB", [maxToolUploadCount]));
      return;
    }
    if (isFile && attachments.refs.length + files.length > maxToolFiles) {
      message.error(t("最多可加入 {0} 個檔案，請減少這次選取的檔案", [maxToolFiles]));
      return;
    }
    setUploadStatus("uploading");
    const body = new FormData();
    body.set("mode", isFile ? "file" : "search");
    for (const file of files) body.append("file", file);
    try {
      const response = await fetch(endpoint, { method: "POST", body });
      const result = await readJson<{
        attachments: ToolUploadAttachment[];
        error: string;
        status: "ready" | "indexing";
      }>(response);
      if (!response.ok || !result.attachments?.length) {
        throw new Error(result.error || (response.status === 413 ? "每次上傳的檔案總大小上限為 10 MB" : "無法上傳檔案"));
      }
      if (result.status === "indexing") {
        await checkIndex(result.attachments[0]);
      } else {
        addUploads(result.attachments);
      }
    } catch (error) {
      message.error(error instanceof Error ? translateUploadError(error.message) : t("無法上傳檔案"));
    } finally {
      setUploadStatus(null);
    }
  }

  const availableGroups: {
    key: string;
    title: string;
    items: { key: string; name: string; tool: Record<string, unknown>; configuredIndex?: number; createOnly?: boolean; description?: string; unsupported?: boolean }[];
  }[] = [
    { key: "built-in", title: t("內建工具"), items: [
      { key: "code_interpreter", name: t("程式碼直譯器"), tool: { type: "code_interpreter", container: { type: "auto" } } },
      { key: "shell", name: "Hosted Shell", tool: { type: "shell", environment: { type: "container_auto" } } },
    ] },
    { key: "files", title: t("檔案與搜尋"), items: [
      { key: "file_search", name: t("檔案搜尋"), tool: { type: "file_search", vector_store_ids: [] } },
    ] },
    { key: "custom", title: t("自訂函式"), items: [
      ...runtimeFunctions.map((runtime) => ({ key: `runtime-${runtime.name}`, name: runtime.name, tool: runtime.tool, description: t(runtime.description) })),
      ...props.tools.flatMap((configured, index) => configured.type === "function" && !runtimeFunctionNames.has(String(configured.name)) ? [{
        key: `function-${index}`,
        name: String(configured.name || t("自訂函式")),
        tool: configured,
        configuredIndex: index,
        description: t("執行環境沒有此函式的處理程式，模型呼叫時只會得到「Unknown tool」。"),
        unsupported: true,
      }] : []),
      { key: "custom_function", name: t("新增自訂函式"), tool: { type: "function", name: "", description: "", parameters: { type: "object", properties: {} } }, createOnly: true },
    ] },
    { key: "integrations", title: t("外部整合"), items: props.templates.filter((template) => template.tool.type === "mcp").map((template) => ({ key: template.key, name: toolLabel(template.tool), tool: template.tool })) },
    { key: "other", title: t("其他工具"), items: props.templates.filter((template) => !["mcp", "function", "code_interpreter", "shell", "file_search"].includes(String(template.tool.type))).map((template) => ({ key: template.key, name: toolLabel(template.tool), tool: template.tool })) },
  ];
  /** A short plain-language note on what a tool does, for the (!) next to it. */
  function toolHelp(item: (typeof availableGroups)[number]["items"][number]): string {
    if (item.description) return item.description;
    switch (String(item.tool.type)) {
      case "code_interpreter": return t("讓模型在沙盒裡撰寫並執行 Python 程式，用來計算、分析資料、處理檔案與產生圖表。");
      case "shell": return t("讓模型在託管的容器中執行 shell 指令與技能（skills），可讀寫 /mnt/data 下的附加檔案。");
      case "file_search": return t("從已附加的向量資料庫搜尋內容，讓模型根據你的文件回答。");
      case "web_search": return t("讓模型上網搜尋最新資訊，並在回答中附上來源。");
      case "image_generation": return t("讓模型依文字描述產生或編輯圖片。");
      case "mcp": return t("透過 MCP 連到外部伺服器，使用該伺服器提供的工具。");
      case "programmatic_tool_calling": return t("讓模型以程式碼組合並呼叫其他已啟用的工具。");
      case "function": return t("自訂函式：由你定義名稱與參數，模型可以呼叫；執行環境需要有對應的處理程式才會真的執行。");
      default: return t("工具類型：{0}", [String(item.tool.type)]);
    }
  }
  function configuredIndex(item: (typeof availableGroups)[number]["items"][number]) {
    if (item.createOnly) return -1;
    if (item.configuredIndex !== undefined) return item.configuredIndex;
    return props.tools.findIndex((configured) => toolLabel(configured) === toolLabel(item.tool));
  }

  return (
    <>
      {hasLocalShell(props.tools) && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          title={t("Shell 工具的執行環境是 local：網頁聊天與實體裝置都不會執行 local shell，模型要求的指令不會被執行。請改用 OpenAI 代管的環境（container_auto）。")}
        />
      )}
      <section className="available-tools-section">
        <Typography.Title level={5}>{t("可用工具")}</Typography.Title>
        <Typography.Paragraph type="secondary">{t("展開分類，使用開關管理工具。")}</Typography.Paragraph>
        <Collapse items={availableGroups.filter((group) => group.items.length > 0).map((group) => ({
          key: group.key,
          label: <Space><span>{group.title}</span>{group.items.some((item) => !item.createOnly) && <Tag>{group.items.filter((item) => configuredIndex(item) >= 0).length}/{group.items.filter((item) => !item.createOnly).length}</Tag>}</Space>,
          children: <div className="available-tools-list">{group.items.map((item) => {
            const activeIndex = configuredIndex(item);
            const enabled = activeIndex >= 0;
            return <article className={`available-tool-row${enabled ? " is-enabled" : ""}`} key={item.key}>
              <div className="enabled-tool-info"><strong>{item.name}</strong><Popover trigger="click" placement="right" title={item.name} content={<div className="tool-help">{toolHelp(item)}</div>}><button type="button" className="tool-help-button" aria-label={`${item.name}：${t("工具說明")}`}><ExclamationCircleOutlined /></button></Popover><Typography.Text type="secondary">{String(item.tool.type)}</Typography.Text>{enabled && <Tag color="blue">{t("已啟用")}</Tag>}{item.unsupported && <Tag color="warning">{t("執行環境不會執行")}</Tag>}{item.description && <Typography.Text type="secondary" className="available-tool-description">{item.description}</Typography.Text>}</div>
              <Space wrap>
                {enabled && <Button type="link" size="small" onClick={() => open(activeIndex, props.tools[activeIndex])}>{props.readOnly ? t("檢視") : t("設定")}</Button>}
                {item.createOnly ? <Button disabled={props.readOnly} onClick={() => open("new", item.tool)}>{t("建立並設定")}</Button> : <Switch
                  checked={enabled}
                  disabled={props.readOnly}
                  aria-label={`${item.name} ${enabled ? t("已啟用") : t("未啟用")}`}
                  onChange={(checked) => {
                    if (!checked && activeIndex >= 0) props.onChange(props.tools.filter((_, index) => index !== activeIndex));
                    else if (checked && activeIndex < 0) {
                      if (item.tool.type === "file_search" || item.tool.type === "code_interpreter" || item.tool.type === "shell") open("new", item.tool);
                      else props.onChange([...props.tools, structuredClone(item.tool)]);
                    }
                  }}
                />}
              </Space>
            </article>;
          })}</div>,
        }))} />
      </section>
      <Modal
        width={760}
        title={editing === "new" ? t("新增工具") : t("工具設定")}
        open={editing !== null}
        onCancel={() => { if (!uploading) setEditing(null); }}
        closable={!uploading}
        keyboard={!uploading}
        mask={{ closable: !uploading }}
        cancelButtonProps={{ disabled: uploading }}
        okText={t("套用")}
        okButtonProps={{ disabled: props.readOnly || !tool || needsVectorStore || uploading || !!pendingIndex }}
        onOk={() => {
          if (!tool || needsVectorStore || uploading || pendingIndex) return;
          if (editing === "new") props.onChange([...props.tools, tool]);
          else if (typeof editing === "number") props.onChange(props.tools.map((t, j) => (j === editing ? tool : t)));
          setEditing(null);
        }}
      >
        {attachments && (
          <Form layout="vertical">
            <Form.Item
              label={isFile ? t("已附加的檔案") : t("搜尋資料來源")}
              htmlFor="tool-attachment-ids"
              extra={props.canUpload ? undefined : t("如已有同專案的識別碼，可以直接輸入並按 Enter 加入。")}
            >
              <Select
                id="tool-attachment-ids"
                aria-label={isFile ? t("附件檔案 ID") : t("向量資料庫 ID")}
                mode="tags"
                value={attachments.refs}
                options={attachments.refs.map((id) => ({ value: id, label: names[id]?.join("、") || id }))}
                maxTagTextLength={60}
                disabled={props.readOnly || uploading}
                onChange={(ids: string[]) => {
                  const pattern = isFile ? toolFileId : toolVectorStoreId;
                  if (ids.some((id) => !pattern.test(id) && !attachments.refs.includes(id))) {
                    message.error(isFile ? t("請輸入有效的檔案 ID") : t("請輸入有效的向量資料庫 ID"));
                    return;
                  }
                  if (isFile && ids.length > maxToolFiles && ids.length > attachments.refs.length) {
                    message.error(t("最多可加入 {0} 個檔案", [maxToolFiles]));
                    return;
                  }
                  setText(JSON.stringify(withAttachmentNames(attachments.apply(ids), ids, names), null, 2));
                }}
              />
            </Form.Item>
            {!props.readOnly && (
              props.canUpload ? (
                <Form.Item
                  label={t("上傳本機檔案")}
                  htmlFor="tool-upload-file"
                  extra={isFile ? t("每次最多 10 個檔案，總大小 10 MB。") : t("每次最多 10 個檔案，總大小 10 MB。同一批檔案會一起加入搜尋。")}
                >
                  <input
                    id="tool-upload-file"
                    type="file"
                    multiple
                    style={{ maxWidth: "100%" }}
                    disabled={uploading || !!pendingIndex || (isFile && attachments.refs.length >= maxToolFiles)}
                    onChange={(event) => {
                      void upload(Array.from(event.target.files ?? []));
                      event.target.value = "";
                    }}
                  />
                  {uploading && <span role="status">{" "}{uploadStatus === "indexing" ? t("正在建立搜尋索引…") : t("上傳中…")}</span>}
                  {pendingIndex && !uploading && (
                    <Space wrap>
                      <Button type="link" onClick={() => void checkIndex(pendingIndex)}>{t("重新檢查索引")}</Button>
                      <Button type="link" onClick={() => setPendingIndex(undefined)}>{t("略過這批檔案")}</Button>
                    </Space>
                  )}
                </Form.Item>
              ) : (
                <Typography.Paragraph type="secondary">{t("此專案尚未啟用本機上傳。")}</Typography.Paragraph>
              )
            )}
          </Form>
        )}
        {skills && (
          <Form layout="vertical">
            <Form.Item
              label="Skills"
              htmlFor="tool-skill-ids"
              validateStatus={skillsError ? "warning" : undefined}
              help={skillsError ? translateUploadError(skillsError) : undefined}
              extra={skillsError ? undefined : t("選擇專案內已有的 skill，Hosted Shell 執行時模型可以讀取並使用它。")}
            >
              <Select
                id="tool-skill-ids"
                aria-label="Skills"
                mode="tags"
                value={skills.ids}
                placeholder={t("選擇或輸入 skill ID")}
                loading={wantsSkillList && !projectSkills && !skillsError}
                options={(projectSkills ?? []).map(({ id, name, description }) => ({ value: id, label: name, title: description }))}
                optionFilterProp="label"
                maxTagTextLength={40}
                disabled={props.readOnly || uploading}
                onChange={(ids: string[]) => {
                  if (ids.some((id) => !toolSkillId.test(id) && !skills.ids.includes(id))) {
                    message.error(t("請輸入有效的 skill ID"));
                    return;
                  }
                  if (ids.length > maxToolSkills && ids.length > skills.ids.length) {
                    message.error(t("最多可加入 {0} 個 skill", [maxToolSkills]));
                    return;
                  }
                  setText(JSON.stringify(skills.apply(ids), null, 2));
                }}
              />
            </Form.Item>
            {props.canUpload && !props.readOnly && (
              <Form.Item extra={t("上傳 skill 的 ZIP、管理版本、檢視內容與刪除。")}>
                <Button onClick={() => setManagerOpen(true)} disabled={uploading}>{t("管理 Skills")}</Button>
              </Form.Item>
            )}
            {skills.ids.length > 0 && (
              <Form.Item
                label={t("使用的版本")}
                extra={t("跟隨預設版本時，skill 換了預設版本就會自動改用新版本；固定版本則不會變動。")}
              >
                <Space orientation="vertical" size={6} style={{ width: "100%" }}>
                  {skills.ids.map((id) => {
                    const known = projectSkills?.find((skill) => skill.id === id);
                    return (
                      <Flex key={id} align="center" justify="space-between" gap={12} wrap>
                        <Typography.Text ellipsis style={{ maxWidth: 360 }} title={id}>{known?.name ?? id}</Typography.Text>
                        <SkillVersionSelect
                          agentId={props.agentId}
                          skillId={id}
                          defaultVersion={known?.defaultVersion}
                          latestVersion={known?.latestVersion}
                          onRead={(read) => setProjectSkills((now) => now?.map((skill) => (skill.id === read.id ? { ...skill, ...read } : skill)) ?? null)}
                          value={skills.versions[id]}
                          canList={props.canUpload}
                          disabled={props.readOnly || uploading}
                          onChange={(version) => setText(JSON.stringify(skills.setVersion(id, version), null, 2))}
                        />
                      </Flex>
                    );
                  })}
                </Space>
              </Form.Item>
            )}
          </Form>
        )}
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          {rich("在已授權的 MCP 憑證欄位填入 {0}。管理員可在「管理 / 憑證」授權專案、伺服器與欄位。", [<code key="secret">{"{{secret:name}}"}</code>])}</Typography.Paragraph>
        <div style={{ border: "1px solid #e5e7eb" }}>
          <Editor
            height="50vh"
            defaultLanguage="json"
            value={text}
            onChange={(v) => setText(v ?? "")}
            options={{ readOnly: props.readOnly || uploading || !!pendingIndex, minimap: { enabled: false }, fontSize: 13 }}
          />
        </div>
        {error && <Typography.Text type="danger">{translateUploadError(error)}</Typography.Text>}
      </Modal>
      {skills && props.canUpload && !props.readOnly && (
        <SkillManager
          agentId={props.agentId}
          open={managerOpen}
          attachedIds={skills.ids}
          canAttach={!props.readOnly}
          onClose={() => setManagerOpen(false)}
          onAttach={(id) => {
            if (skills.ids.includes(id)) return true;
            if (skills.ids.length >= maxToolSkills) {
              message.error(t("最多可加入 {0} 個 skill", [maxToolSkills]));
              return false;
            }
            setText(JSON.stringify(skills.apply([...skills.ids, id]), null, 2));
            return true;
          }}
          onChanged={(skills) => setProjectSkills(skills ?? null)}
        />
      )}
    </>
  );
}

function VersionList(props: {
  agentId: string;
  versions: VersionMeta[];
  published: number | null;
  selected: number | null;
  canEdit: boolean;
  onOpen: (v: number) => void;
}) {
  const { t, error, locale } = useI18n();
  const router = useRouter();
  const { message } = App.useApp();
  return (
    <Card id="version-history" className="version-history-card" title={<Space size={8}><span>{t("版本")}</span><Tag className="version-history-count">{props.versions.length}</Tag></Space>} size="small">
      <div className="version-history-list">
        {props.versions.map((v) => (
          <div key={v.version} className={`version-history-item${v.version === props.selected ? " is-selected" : ""}`}>
            <button type="button" className="version-history-main" onClick={() => props.onOpen(v.version)} aria-current={v.version === props.selected ? "true" : undefined}>
              <div className="version-history-item-heading">
                <Space size={6} wrap>
                  <strong>v{v.version}</strong>
                  {v.version === props.published && <Tag color="blue">{t("發布中")}</Tag>}
                  {v.source === "openai-import" && <Tag className="version-source-tag">{t("OpenAI 匯入")}</Tag>}
                </Space>
              </div>
              <div className="version-history-meta">
                <span>{formatTaipei(v.createdAt, locale)}</span>
                <span>{v.createdBy ?? "OpenAI"}</span>
                <span>{v.model}</span>
              </div>
              {v.note && <div className="version-history-note">{v.note}</div>}
            </button>
            <div className="version-history-actions">
              {props.versions.length > 1 && (
                <Link
                  className="version-history-icon-action"
                  href={`/agents/${props.agentId}/compare?a=${v.version === props.published || props.published === null ? Math.max(1, v.version - 1) : props.published}&b=${v.version}`}
                  aria-label={`${t("比對")} v${v.version}`}
                  title={`${t("比對")} v${v.version}`}
                >
                  <DiffOutlined aria-hidden="true" />
                </Link>
              )}
              {props.canEdit && v.version !== props.published && (
                <Popconfirm
                  title={t("把 v{0} 設為發布中？", [v.version])}
                  description={t("學生端下一次對話就會使用這個版本。")}
                  onConfirm={async () => {
                    const r = await publishVersionAction(props.agentId, v.version);
                    if (!r.ok) message.error(error(r.error));
                    else message.success(t("已發布 v{0}", [v.version]));
                    router.refresh();
                  }}
                >
                  <Button type="text" size="small" icon={<CloudUploadOutlined />} aria-label={`${t("發布")} v${v.version}`} title={`${t("發布")} v${v.version}`} />
                </Popconfirm>
              )}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
