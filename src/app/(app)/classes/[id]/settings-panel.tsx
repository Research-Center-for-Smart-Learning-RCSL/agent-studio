"use client";

import { useEffect, useRef, useState } from "react";
import { App, Button, Checkbox, Form, Input, InputNumber, Popconfirm, Space, Tag, type FormInstance } from "antd";
import { RightOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { CLASS_INPUT_ENVIRONMENTS, CLASS_INPUT_KINDS, DEFAULT_RED_THRESHOLD, DEFAULT_YELLOW_THRESHOLD, type ClassInputEnvironment, type ClassInputKind } from "@/lib/class-settings";
import { agentThresholdFormValues, agentThresholdsInput, MAX_THRESHOLD, type AgentThresholdValues } from "@/lib/class-settings-input";
import { useAct } from "../use-act";
import { useRouter } from "next/navigation";
import { addTeacherAction, archiveClassAction, removeTeacherAction, resetClassCodeAction, saveSettingsAction } from "./settings-actions";
import { AGENT_THRESHOLDS_ANCHOR, INTERACTION_SETTINGS_ANCHOR } from "./class-tabs";
import { RangesPreview, validPair, ZeroTargetWarning } from "./threshold-preview";
import { InfoTip } from "../info-tip";
import styles from "../classes.module.css";

export type SettingsValues = {
  name: string;
  redThreshold: number;
  yellowThreshold: number;
  statsFrom: string | null;
  statsTo: string | null;
  countedInputs: ClassInputKind[];
};

export type TeacherEntry = { email: string; name: string | null };

/** An agent of the class's statistics, with the class's own thresholds for it when it has any. */
export type SettingsAgent = { id: string; name: string; projectName: string; classWide: boolean; students: number; thresholds: { redThreshold: number; yellowThreshold: number } | null };

type Props = { classId: string; classCode: string; archived: boolean; settings: SettingsValues; agents: SettingsAgent[]; me: string; teachers: TeacherEntry[] };

/** Whether a field of the form sits in the folded advanced part. */
export const isFoldedField = (name: readonly (string | number)[]) => name[0] === "countedInputs" || name[0] === "agentThresholds";

type FormValues = Omit<SettingsValues, "statsFrom" | "statsTo"> & { statsFrom: string; statsTo: string; agentThresholds?: Record<string, AgentThresholdValues> };

function AgentThresholdRow({ agent, form, classRed, classYellow }: { agent: SettingsAgent; form: FormInstance<FormValues>; classRed: number | null; classYellow: number | null }) {
  const { t } = useI18n();
  const base = ["agentThresholds", agent.id] as const;
  const custom = Form.useWatch([...base, "custom"], form) ?? agent.thresholds !== null;
  const red = Form.useWatch([...base, "redThreshold"], form);
  const yellow = Form.useWatch([...base, "yellowThreshold"], form);
  const inherited = validPair(classRed, classYellow);
  const titleId = `agent-threshold-${agent.id}`;
  const rule = { required: true, type: "number" as const, min: 0, max: MAX_THRESHOLD, message: t("門檻必須是 0 到 1000 的整數") };
  return (
    // A group named by the agent, so each field's name is heard with the agent it belongs to.
    <li role="group" className={custom ? `${styles.agentThreshold} ${styles.agentThresholdCustom}` : styles.agentThreshold} aria-labelledby={titleId}>
      <span id={titleId} className={styles.agentThresholdName}>
        {agent.name} <span className={styles.meta}>{agent.projectName} · {agent.classWide ? t("全班") : t("{0} 位學生", [agent.students])}</span>
      </span>
      <Form.Item name={[...base, "custom"]} valuePropName="checked" noStyle>
        <Checkbox aria-label={t("{0}：自訂門檻", [agent.name])}>{t("自訂")}</Checkbox>
      </Form.Item>
      {custom ? (
        <>
          <Form.Item name={[...base, "redThreshold"]} label={t("持續觀察起點")} className={styles.agentThresholdField} rules={[rule]}>
            <InputNumber aria-label={t("{0}：持續觀察起點", [agent.name])} min={0} max={MAX_THRESHOLD} precision={0} suffix={t("次")} style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name={[...base, "yellowThreshold"]} label={t("達標次數")} className={styles.agentThresholdField} dependencies={[[...base, "redThreshold"]]} rules={[
            rule,
            ({ getFieldValue }) => ({ validator: (_, value) => (value === undefined || value === null || value >= getFieldValue([...base, "redThreshold"]) ? Promise.resolve() : Promise.reject(new Error(t("達標次數不能小於持續觀察起點")))) }),
          ]}>
            <InputNumber aria-label={t("{0}：達標次數", [agent.name])} min={0} max={MAX_THRESHOLD} precision={0} suffix={t("次")} style={{ width: "100%" }} />
          </Form.Item>
          <div className={styles.agentThresholdWarning}><ZeroTargetWarning red={red} yellow={yellow} /></div>
        </>
      ) : (
        <span className={`${styles.meta} ${styles.agentThresholdInherited}`}>
          {inherited ? t("沿用班級門檻（{0} 與 {1} 次）", [inherited[0], inherited[1]]) : t("沿用班級門檻")}
        </span>
      )}
    </li>
  );
}

function BasicsForm({ classId, classCode, archived, settings, agents }: Pick<Props, "classId" | "classCode" | "archived" | "settings" | "agents">) {
  const { t } = useI18n();
  const act = useAct();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [busy, setBusy] = useState(false);
  // Undefined until the form is mounted; null once a field is cleared, which must not fall back to the saved value.
  const watchedRed = Form.useWatch("redThreshold", form);
  const watchedYellow = Form.useWatch("yellowThreshold", form);
  const red = watchedRed === undefined ? settings.redThreshold : watchedRed;
  const yellow = watchedYellow === undefined ? settings.yellowThreshold : watchedYellow;
  const interactionTitle = useRef<HTMLHeadingElement>(null);
  const agentThresholdsRef = useRef<HTMLFieldSetElement>(null);
  const advancedRef = useRef<HTMLDetailsElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // A field in the folded part can be scrolled to only once the part is open, which is a render later.
  const pendingScroll = useRef<(string | number)[] | null>(null);
  useEffect(() => {
    if (!advancedOpen || !pendingScroll.current) return;
    form.scrollToField(pendingScroll.current, { block: "center" });
    pendingScroll.current = null;
  }, [advancedOpen, form]);
  const watchedKinds = Form.useWatch("countedInputs", form) as ClassInputKind[] | undefined;
  const watchedAgents = Form.useWatch("agentThresholds", form) as Record<string, AgentThresholdValues> | undefined;
  const countedKinds = (watchedKinds ?? settings.countedInputs).length;
  const customAgents = watchedAgents ? Object.values(watchedAgents).filter((entry) => entry?.custom).length : agents.filter((agent) => agent.thresholds).length;

  // The statistics tab links here by hash. The router scrolls to the section but leaves focus where the link was, and
  // that link is gone with its tab, so keyboard focus would fall back to the top of the page.
  useEffect(() => {
    if (window.location.hash === `#${INTERACTION_SETTINGS_ANCHOR}`) interactionTitle.current?.focus({ preventScroll: true });
    // The agents' thresholds sit in the folded advanced part, where the browser cannot scroll to them by itself.
    // Opened on the element itself rather than through state, so that it is open before the scroll below; its toggle
    // event then brings the state along.
    if (window.location.hash === `#${AGENT_THRESHOLDS_ANCHOR}` && advancedRef.current) {
      advancedRef.current.open = true;
      agentThresholdsRef.current?.scrollIntoView({ block: "start" });
    }
  }, []);

  // Without these labels the stored kinds would be shown as their keys.
  const kindLabels: Record<ClassInputKind, string> = {
    text: t("打字、說話、掃描 NFC 或 QR code、點選平板上的選項"),
    next_button: t("按下綠色的 Next 按鈕"),
    touch: t("摸機器人的身體部位（網頁上點畫面中的機器人，或摸實體機器人）"),
    attachment: t("傳送圖片或檔案"),
  };
  const environmentTags: Record<ClassInputEnvironment, string[]> = {
    both: [t("網頁"), t("機器人")],
    web: [t("網頁")],
    robot: [t("機器人")],
  };

  const submit = async (values: FormValues) => {
    // Enter in a field submits the form again even while the button is loading.
    if (busy) return;
    setBusy(true);
    try {
      const { agentThresholds, ...rest } = values;
      const result = await act(
        saveSettingsAction(classId, { ...rest, statsFrom: values.statsFrom || null, statsTo: values.statsTo || null, agentThresholds: agentThresholdsInput(agents, agentThresholds) }),
      );
      // The answer says whether anything was written, which a plain "saved" would hide.
      if (result.ok) message.success(result.data?.changed.length ? t("已儲存設定") : t("沒有變更"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Form
      form={form}
      className={styles.settingsForm}
      layout="vertical"
      disabled={archived}
      onFinish={submit}
      onFinishFailed={({ errorFields }) => {
        // An error in the folded part would otherwise be invisible, and saving would seem to do nothing. The page goes to
        // the first error, which may be above the folded part; the part opens all the same, so its own errors are seen next.
        const first = errorFields[0]?.name;
        if (!first) return;
        if (advancedOpen || !errorFields.some(({ name }) => isFoldedField(name))) form.scrollToField(first, { block: "center" });
        else {
          pendingScroll.current = first;
          setAdvancedOpen(true);
        }
      }}
      initialValues={{
        ...settings,
        statsFrom: settings.statsFrom ?? "",
        statsTo: settings.statsTo ?? "",
        agentThresholds: agentThresholdFormValues(agents, settings),
      }}
    >
      <section className={styles.settingsCard} aria-labelledby="basics-title">
        <h3 id="basics-title" className={styles.blockTitle}>{t("基本資料")}</h3>
        <div className={styles.pair}>
          <Form.Item name="name" label={t("班級名稱")} rules={[{ required: true, whitespace: true, message: t("請輸入班級名稱") }, { max: 80, message: t("班級名稱最多 80 個字") }]}>
            <Input maxLength={80} />
          </Form.Item>
          <ClassCodeBlock classId={classId} classCode={classCode} archived={archived} />
        </div>
      </section>

      <section id={INTERACTION_SETTINGS_ANCHOR} className={`${styles.settingsCard} ${styles.anchored}`} aria-labelledby="interaction-title">
        <h3 id="interaction-title" ref={interactionTitle} tabIndex={-1} className={styles.blockTitle}>{t("互動統計設定")}</h3>

        <fieldset className={styles.group}>
          <legend className={styles.legend}>{t("統計期間")}<InfoTip label={t("說明：統計期間")} texts={[t("以台北時間計，兩天都計入；留空表示不限。")]} /></legend>
          <div className={styles.pair}>
            <Form.Item name="statsFrom" label={t("開始日期")}>
              <Input type="date" />
            </Form.Item>
            <Form.Item name="statsTo" label={t("結束日期")} dependencies={["statsFrom"]} rules={[
              ({ getFieldValue }) => ({ validator: (_, value) => (!value || !getFieldValue("statsFrom") || getFieldValue("statsFrom") <= value ? Promise.resolve() : Promise.reject(new Error(t("開始日期不能晚於結束日期")))) }),
            ]}>
              <Input type="date" />
            </Form.Item>
          </div>
        </fieldset>

        <fieldset className={styles.group}>
          <legend className={styles.legend}>
            {t("互動警示門檻")}
            <InfoTip
              label={t("說明：互動警示門檻")}
              texts={[
                t("每位學生在統計期間內、用進階設定中勾選的輸入算出的互動次數，決定他的互動狀態。"),
                t("{0}：{1}", [t("持續觀察起點"), t("少於這個次數是「需要關注」；設為 0 就不會出現。")]),
                t("{0}：{1}", [t("達標次數"), t("達到這個次數是「已達標」；和起點相同就沒有「持續觀察」。")]),
                t("門檻只決定頁面和匯出檔裡顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。"),
              ]}
            />
          </legend>
          <RangesPreview red={red} yellow={yellow} />
          <div className={styles.thresholdRow}>
            <Form.Item name="redThreshold" label={t("持續觀察起點")} rules={[{ required: true, type: "number", min: 0, max: MAX_THRESHOLD, message: t("門檻必須是 0 到 1000 的整數") }]}>
              <InputNumber mode="spinner" min={0} max={MAX_THRESHOLD} precision={0} suffix={t("次")} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="yellowThreshold" label={t("達標次數")} dependencies={["redThreshold"]} rules={[
              { required: true, type: "number", min: 0, max: MAX_THRESHOLD, message: t("門檻必須是 0 到 1000 的整數") },
              ({ getFieldValue }) => ({ validator: (_, value) => (value === undefined || value === null || value >= getFieldValue("redThreshold") ? Promise.resolve() : Promise.reject(new Error(t("達標次數不能小於持續觀察起點")))) }),
            ]}>
              <InputNumber mode="spinner" min={0} max={MAX_THRESHOLD} precision={0} suffix={t("次")} style={{ width: "100%" }} />
            </Form.Item>
            {/* A blank label keeps the button level with the fields beside it. */}
            <Form.Item label=" " colon={false} className={styles.thresholdReset}>
              <Button
                onClick={() => {
                  form.setFieldsValue({ redThreshold: DEFAULT_RED_THRESHOLD, yellowThreshold: DEFAULT_YELLOW_THRESHOLD });
                  // setFieldsValue clears the errors only of fields whose value changed and checks neither again, so an
                  // "below the observation start" error on an unchanged field would stay on screen.
                  form.validateFields(["redThreshold", "yellowThreshold"]).catch(() => undefined);
                }}
              >
                {t("恢復預設值（{0} 與 {1} 次）", [DEFAULT_RED_THRESHOLD, DEFAULT_YELLOW_THRESHOLD])}
              </Button>
            </Form.Item>
          </div>
          <ZeroTargetWarning red={red} yellow={yellow} />
        </fieldset>

        <details ref={advancedRef} className={styles.advanced} open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
          <summary className={styles.advancedSummary}>
            <RightOutlined className={styles.advancedCaret} aria-hidden />
            <span className={styles.advancedTitle}>{t("進階設定")}</span>
            <span className={styles.meta}>
              {countedKinds === CLASS_INPUT_KINDS.length ? t("{0} 種輸入都計入", [countedKinds]) : t("計入 {0} 種輸入，共 {1} 種", [countedKinds, CLASS_INPUT_KINDS.length])}
              {agents.length > 0 && ` · ${customAgents > 0 ? t("{0} 個 Agent 自訂門檻", [customAgents]) : t("各 Agent 沿用班級門檻")}`}
            </span>
          </summary>
          <div className={styles.advancedBody}>
            <fieldset className={styles.group}>
              <legend className={styles.legend}>
                {t("哪些輸入算一次互動")}
                <InfoTip
                  label={t("說明：哪些輸入算一次互動")}
                  texts={[
                    t("一次互動是 Agent 成功回覆、而且學生輸入不是空的一個回合；只有勾選的輸入會計入。"),
                    t("標籤表示這種輸入能在哪裡使用：網頁（用瀏覽器開啟 agent.rcsl.online）或實體機器人。"),
                    t("只列出學生自己選擇的輸入。Agent 回覆中的 [NEXT STEP] 標籤自動前進，以及逾時自動送出，都是事先設計好或自動發生的，不是學生的互動，一律不計入。"),
                  ]}
                />
              </legend>
              <Form.Item name="countedInputs" rules={[{ required: true, type: "array", min: 1, message: t("至少要選一種輸入類型") }]}>
                <Checkbox.Group className={styles.kinds}>
                  {CLASS_INPUT_KINDS.map((kind) => (
                    <Checkbox key={kind} value={kind}>
                      {kindLabels[kind]}{" "}
                      <span className={styles.envTags}>
                        {environmentTags[CLASS_INPUT_ENVIRONMENTS[kind]].map((tag) => (
                          <Tag key={tag} className={styles.envTag}>{tag}</Tag>
                        ))}
                      </span>
                    </Checkbox>
                  ))}
                </Checkbox.Group>
              </Form.Item>
              <p className={styles.hint}>{t("目前的統計只包含網頁上的互動，機器人上的互動尚未計入。")}</p>
            </fieldset>

            <fieldset id={AGENT_THRESHOLDS_ANCHOR} ref={agentThresholdsRef} className={`${styles.group} ${styles.anchored}`}>
              <legend className={styles.legend}>
                {t("各 Agent 的門檻")}
                <InfoTip label={t("說明：各 Agent 的門檻")} texts={[t("查看單一 Agent 和計算「達標 Agent」時，用這個 Agent 的門檻；沒有自訂的 Agent 沿用上方的班級門檻。全部 Agent 的互動狀態仍看加總次數和班級門檻。")]} />
              </legend>
              {agents.length === 0 ? (
                <p className={styles.hint}>{t("這個班還沒有指派 agent。")}</p>
              ) : (
                <>
                  {/* Hidden from screen readers: each field already names its agent and what it is. */}
                  {customAgents > 0 && (
                    <div className={`${styles.agentThreshold} ${styles.agentThresholdHeader}`} aria-hidden>
                      <span /><span /><span>{t("持續觀察起點")}</span><span>{t("達標次數")}</span>
                    </div>
                  )}
                  {/* role="list": Safari drops list semantics from a list styled without markers. */}
                  <ul role="list" className={styles.agentThresholds}>
                    {agents.map((agent) => <AgentThresholdRow key={agent.id} agent={agent} form={form} classRed={red} classYellow={yellow} />)}
                  </ul>
                </>
              )}
            </fieldset>
          </div>
        </details>
      </section>

      <Button type="primary" htmlType="submit" loading={busy} disabled={archived}>{t("儲存設定")}</Button>
    </Form>
  );
}

function ClassCodeBlock({ classId, classCode, archived }: Pick<Props, "classId" | "classCode" | "archived">) {
  const { t } = useI18n();
  const act = useAct();
  const [busy, setBusy] = useState(false);
  return (
    <div className={styles.subBlock}>
      <h4 id="code-title" className={styles.subTitle}>
        {t("班級代碼")}
        <InfoTip label={t("說明：班級代碼")} texts={[t("平板與機器人輸入這個代碼進入班級模式。重置後舊代碼立刻失效，使用舊代碼的裝置需要輸入新代碼。")]} />
      </h4>
      <Space wrap>
        <span className={styles.bigCode}>{classCode}</span>
        <Popconfirm
          title={t("重置班級代碼？")}
          description={t("舊代碼會立刻失效。")}
          okText={t("重置")}
          cancelText={t("取消")}
          onConfirm={async () => {
            setBusy(true);
            try {
              await act(resetClassCodeAction(classId), { ok: t("已重置班級代碼") });
            } finally {
              setBusy(false);
            }
          }}
        >
          <Button loading={busy} disabled={archived}>{t("重置代碼")}</Button>
        </Popconfirm>
      </Space>
    </div>
  );
}

function TeachersBlock({ classId, archived, me, teachers }: Pick<Props, "classId" | "archived" | "me" | "teachers">) {
  const { t } = useI18n();
  const act = useAct();
  const { message } = App.useApp();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);

  const add = async () => {
    // Enter in the field submits again even while the button is loading.
    if (busy || !email.trim()) return;
    setBusy(true);
    try {
      const result = await act(addTeacherAction(classId, email));
      if (!result.ok) return;
      if (result.data?.added) {
        message.success(t("已加入老師"));
        setEmail("");
      } else message.info(t("對方已經是這個班級的老師"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (target: string) => {
    setBusy(true);
    try {
      const result = await act(removeTeacherAction(classId, target), { refresh: target !== me });
      if (!result.ok) return;
      message.success(t("已移除老師"));
      // Someone who removed themselves no longer teaches the class, so its page would be a 404.
      if (target === me) router.push("/classes");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={styles.settingsCard} aria-labelledby="teachers-title">
      <h3 id="teachers-title" className={styles.blockTitle}>
        {t("共同授課老師")}
        <InfoTip label={t("說明：共同授課老師")} texts={[t("老師可以看到並管理這個班級。對方需要已經登入過 Studio，並且是管理員或已加入某個組織或專案。")]} />
      </h3>
      <ul className={styles.teachers}>
        {teachers.map((entry) => (
          <li key={entry.email} className={styles.teacherRow}>
            <span className={styles.teacherName}>
              {entry.name ? `${entry.name} ` : ""}
              <span className={styles.meta}>{entry.email}{entry.email === me ? ` ${t("（你）")}` : ""}</span>
            </span>
            <Popconfirm
              title={entry.email === me ? t("退出這個班級？") : t("移除這位老師？")}
              description={entry.email === me ? t("退出後你就看不到這個班級了。") : undefined}
              okText={t("移除")}
              okButtonProps={{ danger: true }}
              cancelText={t("取消")}
              onConfirm={() => remove(entry.email)}
            >
              <Button type="link" danger disabled={archived || busy} aria-label={t("移除 {0}", [entry.email])}>{t("移除")}</Button>
            </Popconfirm>
          </li>
        ))}
      </ul>
      <Space.Compact className={styles.addTeacher}>
        <Input
          type="email"
          value={email}
          disabled={archived}
          maxLength={254}
          placeholder={t("老師的電子郵件")}
          aria-label={t("老師的電子郵件")}
          onChange={(event) => setEmail(event.target.value)}
          onPressEnter={add}
        />
        <Button type="primary" loading={busy} disabled={archived} onClick={add}>{t("加入")}</Button>
      </Space.Compact>
    </section>
  );
}

function ArchiveBlock({ classId, archived }: Pick<Props, "classId" | "archived">) {
  const { t } = useI18n();
  const act = useAct();
  const [busy, setBusy] = useState(false);
  const run = async (next: boolean) => {
    setBusy(true);
    try {
      await act(archiveClassAction(classId, next), { ok: next ? t("已封存班級") : t("已恢復班級") });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={styles.settingsCard} aria-labelledby="archive-title">
      <h3 id="archive-title" className={styles.blockTitle}>
        {archived ? t("恢復班級") : t("封存班級")}
        {!archived && <InfoTip label={t("說明：封存班級")} texts={[t("封存後名單與設定不能修改，班級會移到班級列表下方的「已封存」。可以隨時恢復。")]} />}
      </h3>
      {/* The state itself stays in view: it says why nothing on the page can be changed. */}
      {archived && <p className={styles.hint}>{t("這個班級已封存，名單與設定不能修改。恢復後可以再修改。")}</p>}
      {archived ? (
        <Button loading={busy} onClick={() => run(false)}>{t("恢復班級")}</Button>
      ) : (
        <Popconfirm title={t("封存這個班級？")} okText={t("封存")} okButtonProps={{ danger: true }} cancelText={t("取消")} onConfirm={() => run(true)}>
          <Button danger loading={busy}>{t("封存班級")}</Button>
        </Popconfirm>
      )}
    </section>
  );
}

// Everything that shows a message is a child of <App>, which is why SettingsPanel itself uses no useAct.
export function SettingsPanel({ classId, classCode, archived, settings, agents, me, teachers }: Props) {
  return (
    <App component={false}>
      <div className={styles.settings}>
        <BasicsForm classId={classId} classCode={classCode} archived={archived} settings={settings} agents={agents} />
        <div className={styles.settingsSide}>
          <TeachersBlock classId={classId} archived={archived} me={me} teachers={teachers} />
          <ArchiveBlock classId={classId} archived={archived} />
        </div>
      </div>
    </App>
  );
}
