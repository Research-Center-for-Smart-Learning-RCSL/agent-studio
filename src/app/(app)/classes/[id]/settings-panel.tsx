"use client";

import { useState } from "react";
import { App, Button, Checkbox, Form, Input, InputNumber, Popconfirm, Space } from "antd";
import { useI18n } from "@/lib/i18n-client";
import { CLASS_INPUT_KINDS, type ClassInputKind } from "@/lib/class-settings";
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

function BasicsForm({ classId, archived, settings }: Pick<Props, "classId" | "archived" | "settings">) {
  const { t } = useI18n();
  const act = useAct();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [busy, setBusy] = useState(false);
  const red = Form.useWatch("redThreshold", form) ?? settings.redThreshold;
  const yellow = Form.useWatch("yellowThreshold", form) ?? settings.yellowThreshold;

  // Without these labels the stored kinds would be shown as their keys.
  const kindLabels: Record<ClassInputKind, string> = {
    text: t("一般輸入（學生打字或說話）"),
    next_step: t("NEXT STEP（下一步按鈕）"),
    belly_touched: t("BELLY TOUCHED（摸機器人的肚子）"),
    timeout: t("TIMEOUT（逾時自動送出）"),
    attachment: t("附件標記（學生傳了圖片或檔案）"),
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
      <Form.Item name="name" label={t("班級名稱")} rules={[{ required: true, whitespace: true, message: t("請輸入班級名稱") }, { max: 80, message: t("班級名稱最多 80 個字") }]}>
        <Input maxLength={80} />
      </Form.Item>

      <fieldset className={styles.group}>
        <legend className={styles.legend}>{t("燈號門檻")}</legend>
        <div className={styles.pair}>
          <Form.Item name="redThreshold" label={t("紅燈門檻")} rules={[{ required: true, type: "number", min: 0, max: 1000, message: t("門檻必須是 0 到 1000 的整數") }]}>
            <InputNumber min={0} max={1000} precision={0} style={{ width: "100%" }} />
          </Form.Item>
          <Form.Item name="yellowThreshold" label={t("黃燈門檻")} dependencies={["redThreshold"]} rules={[
            { required: true, type: "number", min: 0, max: 1000, message: t("門檻必須是 0 到 1000 的整數") },
            ({ getFieldValue }) => ({ validator: (_, value) => (value === undefined || value === null || value >= getFieldValue("redThreshold") ? Promise.resolve() : Promise.reject(new Error(t("黃燈門檻不能小於紅燈門檻")))) }),
          ]}>
            <InputNumber min={0} max={1000} precision={0} style={{ width: "100%" }} />
          </Form.Item>
        </div>
        <p className={styles.hint}>{t("有效互動數少於 {0} 次為紅燈，少於 {1} 次為黃燈，其餘為綠燈。", [red, yellow])}</p>
      </fieldset>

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
        <p className={styles.hint}>{t("兩天都計入；留空表示不限。")}</p>
      </fieldset>

      <fieldset className={styles.group}>
        <legend className={styles.legend}>{t("計入有效互動的輸入")}</legend>
        <Form.Item name="countedInputs" rules={[{ required: true, type: "array", min: 1, message: t("至少要選一種輸入類型") }]}>
          <Checkbox.Group className={styles.checks} options={CLASS_INPUT_KINDS.map((kind) => ({ value: kind, label: kindLabels[kind] }))} />
        </Form.Item>
        <p className={styles.hint}>{t("NEXT STEP、BELLY TOUCHED、TIMEOUT 與附件標記是裝置代學生送出的輸入，近 30 天約占網頁回合的四成。全部計入時燈號會偏綠，可以取消勾選。")}</p>
      </fieldset>

      <Button type="primary" htmlType="submit" loading={busy} disabled={archived}>{t("儲存設定")}</Button>
    </Form>
  );
}

function ClassCodeBlock({ classId, classCode, archived }: Pick<Props, "classId" | "classCode" | "archived">) {
  const { t } = useI18n();
  const act = useAct();
  const [busy, setBusy] = useState(false);
  return (
    <section className={styles.block} aria-labelledby="code-title">
      <h3 id="code-title" className={styles.blockTitle}>{t("班級代碼")}</h3>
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
    </section>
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
        <BasicsForm classId={classId} archived={archived} settings={settings} />
        <ClassCodeBlock classId={classId} classCode={classCode} archived={archived} />
        <TeachersBlock classId={classId} archived={archived} me={me} teachers={teachers} />
        <ArchiveBlock classId={classId} archived={archived} />
      </div>
    </App>
  );
}
