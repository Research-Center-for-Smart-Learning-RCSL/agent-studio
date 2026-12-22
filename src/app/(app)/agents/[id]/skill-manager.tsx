"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { App, Alert, Button, Checkbox, Collapse, Modal, Popconfirm, Select, Space, Spin, Table, Tag, Typography } from "antd";
import { DeleteOutlined, DownloadOutlined, EyeOutlined, UploadOutlined } from "@ant-design/icons";
import { formatTaipei } from "@/lib/format-time";
import { useI18n } from "@/lib/i18n-client";
import { exampleSkillFilename, exampleSkillZip, inspectSkillZip, SkillPackageError, type SkillBundle, type SkillSummary } from "@/lib/skill-package";
import { confirmSkill, forgetLatest, settleSkill } from "@/lib/skill-settle";

export type Skill = { id: string; name: string; description: string; defaultVersion: string; latestVersion: string; createdAt: number | null; unused?: boolean };
type Version = { version: string; createdAt: number | null };
type SkillUser = { agentId: string; name: string; pins: (string | null)[] };
type Detail = { skill: Skill; versions: Version[]; users: SkillUser[] };

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error || (response.status === 413 ? "ZIP 檔不可超過 50 MB" : "操作失敗，請稍後再試"));
  return result;
}

const skillsBase = (agentId: string) => `/api/agents/${encodeURIComponent(agentId)}/skills`;

async function readDetail(agentId: string, skillId: string): Promise<Detail> {
  const detail = await call<Detail>(`${skillsBase(agentId)}/${encodeURIComponent(skillId)}`);
  return { ...detail, skill: settleSkill(detail.skill) };
}

/** Whether the agent ends up running this version, given what it pins. */
const runsVersion = (user: SkillUser, skill: Skill, version: string) =>
  user.pins.some((pin) => pin === version || (pin === null && version === skill.defaultVersion) || (pin === "latest" && version === skill.latestVersion));

function downloadExample() {
  const url = URL.createObjectURL(new Blob([exampleSkillZip() as BlobPart], { type: "application/zip" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = exampleSkillFilename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Picks a zip and checks it here first, so a mistake is explained before anything is uploaded. */
function ZipPicker(props: { id: string; busy: boolean; offerDefault?: boolean; action: string; onUpload: (file: File, makeDefault: boolean) => Promise<void> }) {
  const { t, error: translate } = useI18n();
  const [file, setFile] = useState<File>();
  const [summary, setSummary] = useState<SkillSummary>();
  const [problem, setProblem] = useState<string>();
  const [makeDefault, setMakeDefault] = useState(false);

  const latest = useRef(0);
  async function choose(chosen: File | undefined) {
    const turn = ++latest.current;
    setFile(undefined);
    setSummary(undefined);
    setProblem(undefined);
    if (!chosen) return;
    try {
      const checked = inspectSkillZip(new Uint8Array(await chosen.arrayBuffer()));
      if (turn !== latest.current) return;
      setSummary(checked);
      setFile(chosen);
    } catch (issue) {
      if (turn !== latest.current) return;
      setProblem(issue instanceof SkillPackageError ? issue.message : "這不是有效的 ZIP 檔");
    }
  }

  return (
    <Space orientation="vertical" size={8} style={{ width: "100%" }}>
      <input
        id={props.id}
        type="file"
        accept=".zip,application/zip"
        aria-label={props.action}
        disabled={props.busy}
        onChange={(event) => {
          void choose(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      {problem && <Alert type="error" showIcon title={translate(problem)} />}
      {summary && file && (
        <Alert
          type="success"
          showIcon
          title={`${summary.name}（${t("{0} 個檔案", [summary.files])}）`}
          description={summary.description}
          action={
            <Space orientation="vertical" size={4}>
              {props.offerDefault && <Checkbox checked={makeDefault} onChange={(event) => setMakeDefault(event.target.checked)}>{t("上傳後設為預設版本")}</Checkbox>}
              <Button type="primary" icon={<UploadOutlined />} loading={props.busy} onClick={() => void props.onUpload(file, makeDefault).then(() => { setFile(undefined); setSummary(undefined); setMakeDefault(false); }, () => undefined)}>{props.action}</Button>
            </Space>
          }
        />
      )}
    </Space>
  );
}

function ContentViewer(props: { agentId: string; target: { skillId: string; version: string } | null; onClose: () => void }) {
  const { t, error: translate } = useI18n();
  const [loaded, setLoaded] = useState<{ key: string; bundle?: SkillBundle; error?: string }>();
  const key = props.target ? `${props.target.skillId}:${props.target.version}` : "";
  useEffect(() => {
    if (!props.target) return;
    let cancelled = false;
    call<SkillBundle>(`${skillsBase(props.agentId)}/${encodeURIComponent(props.target.skillId)}/versions/${encodeURIComponent(props.target.version)}`)
      .then((bundle) => !cancelled && setLoaded({ key, bundle }), (issue: Error) => !cancelled && setLoaded({ key, error: issue.message }));
    return () => { cancelled = true; };
  }, [props.agentId, props.target, key]);
  const current = loaded?.key === key ? loaded : undefined;
  return (
    <Modal width={720} open={!!props.target} title={props.target ? `${t("檢視內容")} v${props.target.version}` : ""} footer={null} onCancel={props.onClose}>
      {!current && <Spin />}
      {current?.error && <Alert type="error" showIcon title={translate(current.error)} />}
      {current?.bundle && (
        <Space orientation="vertical" size={12} style={{ width: "100%" }}>
          <Table
            size="small"
            pagination={false}
            rowKey="path"
            dataSource={current.bundle.files}
            scroll={{ y: 160 }}
            columns={[
              { title: t("檔案"), dataIndex: "path" },
              { title: t("大小"), dataIndex: "size", width: 110, render: (size: number) => (size < 1024 ? `${size} B` : `${(size / 1024).toFixed(1)} KB`) },
            ]}
          />
          {current.bundle.skillMd !== null
            ? <pre style={{ maxHeight: "40vh", overflow: "auto", whiteSpace: "pre-wrap", margin: 0, padding: 12, background: "#f8fafc", border: "1px solid #e5e7eb", fontSize: 12 }}>{current.bundle.skillMd}</pre>
            : <Typography.Text type="secondary">{current.bundle.truncated ? t("SKILL.md 超過 1 MB，無法在這裡預覽，請下載查看。") : t("找不到 SKILL.md。")}</Typography.Text>}
        </Space>
      )}
    </Modal>
  );
}

function SkillDetail(props: { agentId: string; detail: Detail; busy: boolean; run: (work: () => Promise<void>) => Promise<void>; reload: () => Promise<void>; onView: (version: string) => void }) {
  const { t, locale, error: translate } = useI18n();
  const { message } = App.useApp();
  const { skill, versions, users } = props.detail;
  const base = `${skillsBase(props.agentId)}/${encodeURIComponent(skill.id)}`;
  const attempt = (work: () => Promise<void>) => props.run(work).catch(() => undefined);
  const failTranslated = (issue: unknown): never => {
    message.error(issue instanceof Error ? translate(issue.message) : t("操作失敗，請稍後再試"));
    throw issue;
  };

  return (
    <Space orientation="vertical" size={16} style={{ width: "100%" }}>
      {skill.description && <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>{skill.description}</Typography.Paragraph>}
      <div>
        <Typography.Text type="secondary">ID：</Typography.Text>
        <Typography.Text code copyable>{skill.id}</Typography.Text>
      </div>
      <div>
        <Typography.Text strong>{t("使用中的代理人")}</Typography.Text>
        {users.length === 0
          ? <div><Typography.Text type="secondary">{t("目前沒有代理人使用這個 skill。")}</Typography.Text></div>
          : <ul style={{ margin: "4px 0 0", paddingInlineStart: 20 }}>{users.map((user) => (
            <li key={user.agentId}>
              <Link href={`/agents/${user.agentId}`}>{user.name}</Link>{" "}
              <Typography.Text type="secondary">{user.pins.map((pin) => (pin === null ? t("跟隨預設版本") : pin === "latest" ? t("最新版") : `v${pin}`)).join("、")}</Typography.Text>
            </li>
          ))}</ul>}
      </div>
      <Table
        size="small"
        pagination={false}
        rowKey="version"
        dataSource={versions}
        columns={[
          {
            title: t("版本"), dataIndex: "version", width: 140,
            render: (version: string) => (
              <Space size={4} wrap>
                <strong>v{version}</strong>
                {version === skill.defaultVersion && <Tag color="blue">{t("預設")}</Tag>}
                {version === skill.latestVersion && <Tag>{t("最新")}</Tag>}
              </Space>
            ),
          },
          { title: t("建立時間"), dataIndex: "createdAt", width: 160, render: (at: number | null) => (at ? formatTaipei(at * 1000, locale, false) : "") },
          { title: t("使用中"), width: 90, render: (_: unknown, row: Version) => users.filter((user) => runsVersion(user, skill, row.version)).length },
          {
            title: t("操作"), key: "actions",
            render: (_: unknown, row: Version) => {
              const running = users.filter((user) => runsVersion(user, skill, row.version)).length;
              const isDefault = row.version === skill.defaultVersion;
              return (
                <Space size={0} wrap>
                  <Button type="link" size="small" icon={<EyeOutlined />} onClick={() => props.onView(row.version)}>{t("檢視")}</Button>
                  <Button type="link" size="small" icon={<DownloadOutlined />} href={`${base}/versions/${encodeURIComponent(row.version)}?download=1`} target="_blank" rel="noopener">{t("下載")}</Button>
                  {!isDefault && (
                    <Button
                      type="link"
                      size="small"
                      disabled={props.busy}
                      onClick={() => void attempt(async () => {
                        await call(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ defaultVersion: row.version }) }).catch(failTranslated);
                        confirmSkill(skill.id, { defaultVersion: row.version });
                        message.success(t("已把 v{0} 設為預設版本", [row.version]));
                        await props.reload();
                      })}
                    >{t("設為預設")}</Button>
                  )}
                  <Popconfirm
                    title={t("刪除 v{0}？", [row.version])}
                    description={running > 0 ? t("{0} 個代理人正在使用這個版本，刪除後它們執行時會失敗。", [running]) : t("刪除後無法復原。")}
                    okText={t("刪除")}
                    cancelText={t("取消")}
                    okButtonProps={{ danger: true }}
                    disabled={isDefault || props.busy}
                    onConfirm={() => attempt(async () => {
                      await call(`${base}/versions/${encodeURIComponent(row.version)}`, { method: "DELETE" }).catch(failTranslated);
                      forgetLatest(skill.id);
                      message.success(t("已刪除 v{0}", [row.version]));
                      await props.reload();
                    })}
                  >
                    <Button type="link" size="small" danger icon={<DeleteOutlined />} disabled={isDefault || props.busy} title={isDefault ? t("預設版本不能刪除，請先把其他版本設為預設") : undefined}>{t("刪除")}</Button>
                  </Popconfirm>
                </Space>
              );
            },
          },
        ]}
      />
      <div>
        <Typography.Text strong>{t("上傳新版本")}</Typography.Text>
        <ZipPicker
          id={`skill-version-${skill.id}`}
          busy={props.busy}
          offerDefault
          action={t("上傳新版本")}
          onUpload={(file, makeDefault) => props.run(async () => {
            const body = new FormData();
            body.set("file", file);
            body.set("makeDefault", String(makeDefault));
            const result = await call<{ version: Version; ready: boolean; madeDefault: boolean }>(`${base}/versions`, { method: "POST", body }).catch(failTranslated);
            confirmSkill(skill.id, { latestVersion: result.version.version, ...(result.madeDefault && { defaultVersion: result.version.version }) });
            if (!result.ready) message.warning(t("已上傳，但 OpenAI 還在處理這個版本，請稍後再重新整理。"));
            else if (makeDefault && !result.madeDefault) message.warning(t("已上傳 v{0}，但還沒有設為預設版本，請在清單中手動設定", [result.version.version]));
            else message.success(result.madeDefault ? t("已上傳 v{0} 並設為預設版本", [result.version.version]) : t("已上傳 v{0}", [result.version.version]));
            await props.reload();
          })}
        />
      </div>
      <Popconfirm
        title={t("刪除這個 skill？")}
        description={users.length > 0 ? t("{0} 個代理人正在使用它，刪除後它們執行時會失敗。所有版本都會一併刪除，無法復原。", [users.length]) : t("所有版本都會一併刪除，無法復原。")}
        okText={t("刪除")}
        cancelText={t("取消")}
        okButtonProps={{ danger: true }}
        disabled={props.busy}
        onConfirm={() => attempt(async () => {
          await call(base, { method: "DELETE" }).catch(failTranslated);
          message.success(t("已刪除 {0}", [skill.name]));
          await props.reload();
        })}
      >
        <Button danger icon={<DeleteOutlined />} disabled={props.busy}>{t("刪除這個 skill")}</Button>
      </Popconfirm>
    </Space>
  );
}

/** Manages the skills of the agent's OpenAI project: upload, versions, default, content, download, delete. */
export function SkillManager(props: {
  agentId: string;
  open: boolean;
  attachedIds: string[];
  canAttach: boolean;
  onClose: () => void;
  onAttach: (skillId: string) => boolean;
  /** Called after a change with the skills as read again, or undefined when they could not be read. */
  onChanged: (skills: Skill[] | undefined) => void;
}) {
  const { t, error: translate, locale } = useI18n();
  const { message } = App.useApp();
  const base = skillsBase(props.agentId);
  const [skills, setSkills] = useState<Skill[]>();
  const [listError, setListError] = useState<string>();
  const [details, setDetails] = useState<Record<string, Detail | { error: string }>>({});
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<{ skillId: string; version: string } | null>(null);
  const { onChanged } = props;

  const loadList = useCallback(async () => {
    try {
      const result = await call<{ skills: Skill[] }>(base);
      const settled = result.skills.map((skill) => settleSkill(skill));
      setSkills(settled);
      setListError(undefined);
      return settled;
    } catch (issue) {
      setListError(issue instanceof Error ? issue.message : "操作失敗，請稍後再試");
    }
  }, [base]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const detail = await readDetail(props.agentId, id);
      setDetails((now) => ({ ...now, [id]: detail }));
    } catch (issue) {
      setDetails((now) => ({ ...now, [id]: { error: issue instanceof Error ? issue.message : "操作失敗，請稍後再試" } }));
    }
  }, [props.agentId]);

  useEffect(() => {
    if (!props.open) return;
    void loadList();
    for (const id of openKeys) void loadDetail(id);
    // Only opening the dialog refreshes; later changes reload what they touched themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, loadList, loadDetail]);

  /** Runs one change at a time and refreshes everything it may have touched. */
  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }, []);

  const reloadAll = useCallback(async (ids: string[]) => {
    const listed = await loadList();
    await Promise.all(ids.map((id) => loadDetail(id)));
    onChanged(listed);
  }, [loadList, loadDetail, onChanged]);

  // A skill added to the open editor but not saved yet looks unused to the server, so it is left out.
  const deletable = (skills ?? []).filter((skill) => skill.unused && !props.attachedIds.includes(skill.id));

  async function cleanUnused() {
    await run(async () => {
      let failed = 0;
      for (const skill of deletable) {
        const response = await fetch(`${base}/${encodeURIComponent(skill.id)}?guard=unused`, { method: "DELETE" }).catch(() => null);
        if (!response?.ok) failed += 1;
      }
      setOpenKeys((keys) => keys.filter((key) => !deletable.some((skill) => skill.id === key)));
      if (failed > 0) message.warning(t("已刪除 {0} 個未使用的 skills，{1} 個無法刪除", [deletable.length - failed, failed]));
      else message.success(t("已刪除 {0} 個未使用的 skills", [deletable.length]));
      await reloadAll([]);
    });
  }

  async function createFrom(file: File) {
    await run(async () => {
      const body = new FormData();
      body.set("file", file);
      try {
        const result = await call<{ skill: Skill; ready: boolean }>(base, { method: "POST", body });
        const attached = props.canAttach && props.onAttach(result.skill.id);
        if (!result.ready) message.warning(t("已上傳，但 OpenAI 還在處理這個 skill，請稍後再重新整理。"));
        else message.success(attached ? t("已上傳 {0}，並加入這個代理人（按「套用」後生效）", [result.skill.name]) : t("已上傳 {0}", [result.skill.name]));
        await reloadAll([]);
        setOpenKeys((keys) => [...keys, result.skill.id]);
        await loadDetail(result.skill.id);
      } catch (issue) {
        message.error(issue instanceof Error ? translate(issue.message) : t("操作失敗，請稍後再試"));
        throw issue;
      }
    });
  }

  return (
    <>
      <Modal
        width={900}
        open={props.open}
        title={t("管理 Skills")}
        footer={<Button onClick={props.onClose} disabled={busy}>{t("關閉")}</Button>}
        onCancel={() => { if (!busy) props.onClose(); }}
        closable={!busy}
        keyboard={!busy}
        mask={{ closable: !busy }}
      >
        <Space orientation="vertical" size={16} style={{ width: "100%" }}>
          <Alert
            type="info"
            showIcon
            title={t("Skill 是一個 ZIP：裡面放一個資料夾，資料夾最上層有 SKILL.md，並可附上 scripts/、references/、assets/ 等檔案。")}
            description={
              <Space orientation="vertical" size={4}>
                <span>{t("資料夾名稱必須與 SKILL.md 開頭 YAML 欄位中的 name 相同；name 只能用小寫英文字母、數字與連字號，另需 description。")}</span>
                <span>{t("限制：ZIP 不超過 50 MB、最多 500 個檔案、單一檔案不超過 25 MB。")}</span>
                <span>{t("Skill 會被模型在 Hosted Shell 的容器裡讀取，也可能執行其中的腳本，請只上傳你信任的內容。")}</span>
                <Button size="small" icon={<DownloadOutlined />} onClick={downloadExample}>{t("下載範例包")}</Button>
              </Space>
            }
          />
          <div>
            <Typography.Text strong>{t("上傳新 skill")}</Typography.Text>
            <ZipPicker id="skill-new" busy={busy} action={t("上傳為新 skill")} onUpload={(file) => createFrom(file)} />
          </div>
          {listError && <Alert type="error" showIcon title={translate(listError)} action={<Button size="small" onClick={() => void loadList()}>{t("重新載入")}</Button>} />}
          {!skills && !listError && <Spin />}
          {skills && skills.length === 0 && <Typography.Text type="secondary">{t("這個專案還沒有 skill。")}</Typography.Text>}
          {deletable.length > 0 && (
            <Popconfirm
              title={t("刪除未使用的 skills？")}
              description={t("沒有任何 Agent 使用（含已封存的 Agent）：{0}。刪除後無法復原。", [deletable.map((skill) => skill.name).join("、")])}
              okText={t("刪除")}
              cancelText={t("取消")}
              okButtonProps={{ danger: true }}
              disabled={busy}
              onConfirm={() => cleanUnused()}
            >
              <Button danger icon={<DeleteOutlined />} disabled={busy}>{t("刪除未使用的 skills（{0}）", [deletable.length])}</Button>
            </Popconfirm>
          )}
          {skills && skills.length > 0 && (
            <Collapse
              activeKey={openKeys}
              onChange={(keys) => {
                const next = (Array.isArray(keys) ? keys : [keys]).map(String);
                setOpenKeys(next);
                for (const id of next) if (!details[id]) void loadDetail(id);
              }}
              items={skills.map((skill) => {
                const detail = details[skill.id];
                const attached = props.attachedIds.includes(skill.id);
                return {
                  key: skill.id,
                  label: (
                    <Space size={8} wrap>
                      <strong>{skill.name}</strong>
                      {skill.defaultVersion && <Tag color="blue">{t("預設")} v{skill.defaultVersion}</Tag>}
                      {deletable.some((entry) => entry.id === skill.id) && <Tag color="orange">{t("未使用")}</Tag>}
                      {skill.createdAt && <Typography.Text type="secondary">{formatTaipei(skill.createdAt * 1000, locale, false)}</Typography.Text>}
                    </Space>
                  ),
                  extra: props.canAttach ? (
                    attached
                      ? <Tag color="green">{t("已加入")}</Tag>
                      : <Button size="small" disabled={busy} onClick={(event) => { event.stopPropagation(); props.onAttach(skill.id); }}>{t("加入這個代理人")}</Button>
                  ) : undefined,
                  children: !detail
                    ? <Spin />
                    : "error" in detail
                      ? <Alert type="error" showIcon title={translate(detail.error)} action={<Button size="small" onClick={() => void loadDetail(skill.id)}>{t("重新載入")}</Button>} />
                      : <SkillDetail
                        agentId={props.agentId}
                        detail={detail}
                        busy={busy}
                        run={run}
                        reload={() => reloadAll([skill.id])}
                        onView={(version) => setViewing({ skillId: skill.id, version })}
                      />,
                };
              })}
            />
          )}
        </Space>
      </Modal>
      <ContentViewer agentId={props.agentId} target={viewing} onClose={() => setViewing(null)} />
    </>
  );
}

/** Chooses which version of a skill an agent runs: the skill's default, the latest, or one fixed version. */
export function SkillVersionSelect(props: {
  agentId: string;
  skillId: string;
  defaultVersion?: string;
  latestVersion?: string;
  value: string | undefined;
  /** Whether the project's skills can be listed; without it only the default, latest and the current pin are offered. */
  canList: boolean;
  disabled: boolean;
  onChange: (version: string | undefined) => void;
  /** Called with the skill as read when the list opens, so the versions named beside the choices are current. */
  onRead: (skill: Skill) => void;
}) {
  const { t, error: translate } = useI18n();
  const [versions, setVersions] = useState<string[]>();
  const [problem, setProblem] = useState<string>();
  const load = () => {
    if (!props.canList) return;
    readDetail(props.agentId, props.skillId)
      .then((detail) => { setVersions(detail.versions.map((version) => version.version)); setProblem(undefined); props.onRead(detail.skill); }, (issue: Error) => setProblem(issue.message));
  };
  const pinned = props.value && props.value !== "latest" ? [props.value] : [];
  const numbers = [...new Set([...(versions ?? []), ...pinned])].sort((a, b) => Number(b) - Number(a));
  return (
    <Select
      size="small"
      style={{ minWidth: 190 }}
      aria-label={t("使用的版本")}
      value={props.value ?? ""}
      disabled={props.disabled}
      status={problem ? "warning" : undefined}
      onOpenChange={(open) => { if (open) load(); }}
      notFoundContent={problem ? translate(problem) : undefined}
      onChange={(value) => props.onChange(value === "" ? undefined : value)}
      options={[
        { value: "", label: props.defaultVersion ? `${t("跟隨預設版本")} (v${props.defaultVersion})` : t("跟隨預設版本") },
        { value: "latest", label: props.latestVersion ? `${t("最新版")} (v${props.latestVersion})` : t("最新版") },
        ...numbers.map((version) => ({ value: version, label: `v${version}` })),
      ]}
    />
  );
}
