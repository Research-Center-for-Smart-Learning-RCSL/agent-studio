"use client";

import { useState } from "react";
import { Alert, App, Button, Checkbox, Form, Input, InputNumber, Popconfirm, Popover, Space, Tag } from "antd";
import { CheckCircleOutlined, CloseCircleOutlined, ExclamationCircleOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { CLASS_INPUT_ENVIRONMENTS, CLASS_INPUT_KINDS, DEFAULT_RED_THRESHOLD, DEFAULT_YELLOW_THRESHOLD, type ClassInputEnvironment, type ClassInputKind } from "@/lib/class-settings";
import { MAX_THRESHOLD } from "@/lib/class-settings-input";
import { lightRanges, type Light } from "@/lib/class-report";
import { rangeText, statusLabels } from "@/lib/class-status-text";
import { useAct } from "../use-act";
import { useRouter } from "next/navigation";
import { addTeacherAction, archiveClassAction, removeTeacherAction, resetClassCodeAction, saveSettingsAction } from "./settings-actions";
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

type Props = { classId: string; classCode: string; archived: boolean; settings: SettingsValues; me: string; teachers: TeacherEntry[] };

type FormValues = Omit<SettingsValues, "statsFrom" | "statsTo"> & { statsFrom: string; statsTo: string };

const LIGHT_ICON: Record<Light, React.ReactNode> = {
  red: <CloseCircleOutlined />,
  yellow: <ExclamationCircleOutlined />,
  green: <CheckCircleOutlined />,
};
const LIGHT_COLOR: Record<Light, string> = { red: "error", yellow: "warning", green: "success" };

/** Whole numbers from 0 to MAX_THRESHOLD, the second not below the first: what the server accepts. */
const validPair = (red: unknown, yellow: unknown): [number, number] | null =>
  Number.isInteger(red) && Number.isInteger(yellow) && (red as number) >= 0 && (yellow as number) >= (red as number) && (yellow as number) <= MAX_THRESHOLD
    ? [red as number, yellow as number]
    : null;

/** What each status will cover with the thresholds as typed, before they are saved. */
function RangesPreview({ red, yellow }: { red: unknown; yellow: unknown }) {
  const { t } = useI18n();
  const pair = validPair(red, yellow);
  if (!pair) return <p className={styles.hint} role="status">{t("請先輸入有效的門檻，才能看到各狀態的範圍。")}</p>;
  const ranges = lightRanges(pair[0], pair[1]);
  const labels = statusLabels(t);
  return (
    <div role="status" aria-live="polite">
      <ul className={styles.ranges} aria-label={t("各狀態的互動次數範圍")}>
        {(["red", "yellow", "green"] as const).map((light) => (
          <li key={light} className={ranges[light] ? styles.range : `${styles.range} ${styles.rangeOff}`}>
            <Tag icon={LIGHT_ICON[light]} color={ranges[light] ? LIGHT_COLOR[light] : undefined}>{labels[light]}</Tag>
            <span>{rangeText(ranges[light], t)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function BasicsForm({ classId, classCode, archived, settings }: Pick<Props, "classId" | "classCode" | "archived" | "settings">) {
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
      const result = await act(saveSettingsAction(classId, { ...values, statsFrom: values.statsFrom || null, statsTo: values.statsTo || null }));
      // The answer says whether anything was written, which a plain "saved" would hide.
      if (result.ok) message.success(result.data?.changed.length ? t("已儲存設定") : t("沒有變更"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Form
      form={form}
      layout="vertical"
      disabled={archived}
      onFinish={submit}
      initialValues={{ ...settings, statsFrom: settings.statsFrom ?? "", statsTo: settings.statsTo ?? "" }}
    >
      <section className={styles.block} aria-labelledby="basics-title">
        <h3 id="basics-title" className={styles.blockTitle}>{t("基本資料")}</h3>
        <Form.Item name="name" label={t("班級名稱")} rules={[{ required: true, whitespace: true, message: t("請輸入班級名稱") }, { max: 80, message: t("班級名稱最多 80 個字") }]}>
          <Input maxLength={80} />
        </Form.Item>
        <ClassCodeBlock classId={classId} classCode={classCode} archived={archived} />
      </section>

      <section id="interaction-settings" className={`${styles.block} ${styles.anchored}`} aria-labelledby="interaction-title">
        <h3 id="interaction-title" className={styles.blockTitle}>{t("互動統計設定")}</h3>

        <fieldset className={styles.group}>
          <legend className={styles.legend}>{t("統計期間")}</legend>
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
          <p className={styles.hint}>{t("以台北時間計，兩天都計入；留空表示不限。")}</p>
        </fieldset>

        <fieldset className={styles.group}>
          <legend className={styles.legend}>{t("哪些輸入算一次互動")}</legend>
          <p className={styles.hint}>{t("一次互動是 Agent 成功回覆、而且學生輸入不是空的一個回合；只有勾選的輸入會計入。標籤表示這種輸入能在哪裡使用：網頁（用瀏覽器開啟 agent.rcsl.online）或實體機器人。")}</p>
          <Form.Item name="countedInputs" rules={[{ required: true, type: "array", min: 1, message: t("至少要選一種輸入類型") }]}>
            <Checkbox.Group className={styles.kinds}>
              {CLASS_INPUT_KINDS.map((kind) => (
                <Checkbox key={kind} value={kind}>
                  {kindLabels[kind]}{" "}
                  {environmentTags[CLASS_INPUT_ENVIRONMENTS[kind]].map((tag) => <Tag key={tag} className={styles.envTag}>{tag}</Tag>)}
                </Checkbox>
              ))}
            </Checkbox.Group>
          </Form.Item>
          <p className={styles.hint}>{t("目前的統計只包含網頁上的互動，機器人上的互動尚未計入。")}</p>
          <p className={styles.hint}>{t("只列出學生自己選擇的輸入。Agent 回覆中的 [NEXT STEP] 標籤自動前進，以及逾時自動送出，都是事先設計好或自動發生的，不是學生的互動，一律不計入。")}</p>
        </fieldset>

        <fieldset className={styles.group}>
          <legend className={styles.legend}>
            {t("互動警示門檻")}
            <Popover
              trigger={["hover", "focus"]}
              placement="rightTop"
              content={<p className={styles.popover}>{t("每位學生在統計期間內、上方勾選的輸入算出的互動次數，決定他的互動狀態。門檻只決定頁面和匯出檔裡顯示的狀態，不會發送任何通知；互動次數代表參與程度，不代表學習成效。")}</p>}
            >
              {/* A button, so the explanation opens from the keyboard (focus) and on a touch screen (a tap is a hover there) as well as on hover. Not "click" too: that closes what the hover just opened. */}
              <Button type="text" size="small" className={styles.infoButton} icon={<ExclamationCircleOutlined />} aria-label={t("說明：互動警示門檻")} />
            </Popover>
          </legend>
          <RangesPreview red={red} yellow={yellow} />
          <div className={styles.pair}>
            <Form.Item name="redThreshold" label={t("持續觀察起點")} extra={t("少於這個次數是「需要關注」；設為 0 就不會出現。")} rules={[{ required: true, type: "number", min: 0, max: MAX_THRESHOLD, message: t("門檻必須是 0 到 1000 的整數") }]}>
              <InputNumber mode="spinner" min={0} max={MAX_THRESHOLD} precision={0} suffix={t("次")} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="yellowThreshold" label={t("達標次數")} extra={t("達到這個次數是「已達標」；和起點相同就沒有「持續觀察」。")} dependencies={["redThreshold"]} rules={[
              { required: true, type: "number", min: 0, max: MAX_THRESHOLD, message: t("門檻必須是 0 到 1000 的整數") },
              ({ getFieldValue }) => ({ validator: (_, value) => (value === undefined || value === null || value >= getFieldValue("redThreshold") ? Promise.resolve() : Promise.reject(new Error(t("達標次數不能小於持續觀察起點")))) }),
            ]}>
              <InputNumber mode="spinner" min={0} max={MAX_THRESHOLD} precision={0} suffix={t("次")} style={{ width: "100%" }} />
            </Form.Item>
          </div>
          {validPair(red, yellow)?.[1] === 0 && <Alert type="warning" showIcon title={t("達標次數是 0：每位可以統計的學生都會顯示「已達標」，沒有互動的學生也一樣。")} />}
          <Button onClick={() => form.setFieldsValue({ redThreshold: DEFAULT_RED_THRESHOLD, yellowThreshold: DEFAULT_YELLOW_THRESHOLD })}>
            {t("恢復預設值（{0} 與 {1} 次）", [DEFAULT_RED_THRESHOLD, DEFAULT_YELLOW_THRESHOLD])}
          </Button>
        </fieldset>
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
    <div className={styles.subBlock} role="group" aria-labelledby="code-title">
      <h4 id="code-title" className={styles.subTitle}>{t("班級代碼")}</h4>
      <p className={styles.hint}>{t("平板與機器人輸入這個代碼進入班級模式。重置後舊代碼立刻失效，使用舊代碼的裝置需要輸入新代碼。")}</p>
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
    <section className={styles.block} aria-labelledby="teachers-title">
      <h3 id="teachers-title" className={styles.blockTitle}>{t("共同授課老師")}</h3>
      <p className={styles.hint}>{t("老師可以看到並管理這個班級。對方需要已經登入過 Studio，並且是管理員或已加入某個組織或專案。")}</p>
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
    <section className={styles.block} aria-labelledby="archive-title">
      <h3 id="archive-title" className={styles.blockTitle}>{archived ? t("恢復班級") : t("封存班級")}</h3>
      <p className={styles.hint}>
        {archived ? t("這個班級已封存，名單與設定不能修改。恢復後可以再修改。") : t("封存後名單與設定不能修改，班級會移到班級列表下方的「已封存」。可以隨時恢復。")}
      </p>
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
export function SettingsPanel({ classId, classCode, archived, settings, me, teachers }: Props) {
  return (
    <App component={false}>
      <div className={styles.settings}>
        <BasicsForm classId={classId} classCode={classCode} archived={archived} settings={settings} />
        <TeachersBlock classId={classId} archived={archived} me={me} teachers={teachers} />
        <ArchiveBlock classId={classId} archived={archived} />
      </div>
    </App>
  );
}
