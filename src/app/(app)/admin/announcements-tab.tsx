"use client";

import { useState } from "react";
import { App, Button, Input, Modal, Popconfirm, Space, Switch, Tabs, Tag, Typography } from "antd";
import { announcementLocales, maxAnnouncementBody, maxAnnouncementTitle, pickText, type LocalizedText } from "@/lib/announcements";
import { formatTaipei } from "@/lib/format-time";
import { useI18n } from "@/lib/i18n-client";
import type { Locale } from "@/lib/i18n";
import { deleteAnnouncementAction, saveAnnouncementAction, type ActionResult } from "../../actions";
import styles from "./admin-panel.module.css";

export type AdminAnnouncement = { id: number; title: LocalizedText; body: LocalizedText; banner: boolean; publishedAt: string; updatedAt: string };

type Act = <T>(promise: Promise<ActionResult<T>>, ok?: string) => Promise<ActionResult<T>>;
type Draft = { id?: number; title: Record<Locale, string>; body: Record<Locale, string>; banner: boolean };

const empty = (): Record<Locale, string> => ({ "zh-Hant": "", en: "", pl: "" });
const fill = (text: LocalizedText): Record<Locale, string> => ({ ...empty(), ...text });
const shortName: Record<Locale, string> = { "zh-Hant": "繁中", en: "EN", pl: "PL" };

export function AnnouncementsTab({ announcements, act }: { announcements: AdminAnnouncement[]; act: Act }) {
  const { t, locale } = useI18n();
  const { modal } = App.useApp();
  const [draft, setDraft] = useState<Draft | null>(null);
  // The draft as it was opened, so closing can tell whether anything would be lost.
  const [opened, setOpened] = useState("");
  const [busy, setBusy] = useState(false);
  const ready = draft !== null && draft.title["zh-Hant"].trim() !== "" && draft.body["zh-Hant"].trim() !== "";
  const languageName: Record<Locale, string> = { "zh-Hant": t("繁體中文"), en: "English", pl: "Polski" };
  const change = (field: "title" | "body", language: Locale, value: string) =>
    setDraft((current) => (current ? { ...current, [field]: { ...current[field], [language]: value } } : current));

  const open = (next: Draft) => {
    setOpened(JSON.stringify(next));
    setDraft(next);
  };

  const close = () => {
    if (!draft || JSON.stringify(draft) === opened) {
      setDraft(null);
      return;
    }
    modal.confirm({
      title: t("放棄尚未儲存的內容？"),
      okText: t("放棄"),
      okButtonProps: { danger: true },
      cancelText: t("繼續編輯"),
      onOk: () => setDraft(null),
    });
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const result = await act(saveAnnouncementAction(draft), t("公告已儲存"));
      if (result.ok) setDraft(null);
    } finally {
      // Whatever happened, the dialog must be dismissable again.
      setBusy(false);
    }
  };

  return (
    <div className={styles.announcements}>
      <p>{t("公告會顯示在「公告」頁面。其他語言選填，沒填的語言會顯示繁體中文。")}</p>
      <Space orientation="vertical" style={{ width: "100%" }}>
        <Button type="primary" onClick={() => open({ title: empty(), body: empty(), banner: false })}>{t("新增公告")}</Button>
        {announcements.length === 0 && <Typography.Text type="secondary">{t("目前沒有公告。")}</Typography.Text>}
        <ul className={styles.announcementList}>
          {announcements.map((row) => (
            <li key={row.id} className={styles.announcementRow}>
              <div className={styles.announcementText}>
                <strong>{pickText(row.title, locale)}</strong>
                <span className={styles.announcementMeta}>
                  {formatTaipei(row.publishedAt, locale, false)}
                  {row.banner && <Tag color="gold">{t("頁首顯示")}</Tag>}
                  {announcementLocales.map((language) => row.title[language] || row.body[language] ? <Tag key={language} title={languageName[language]}>{shortName[language]}</Tag> : null)}
                </span>
              </div>
              <Space wrap>
                <Button size="small" onClick={() => open({ id: row.id, title: fill(row.title), body: fill(row.body), banner: row.banner })}>{t("編輯")}</Button>
                <Popconfirm
                  title={t("刪除公告「{0}」？", [pickText(row.title, locale)])}
                  okText={t("刪除")}
                  cancelText={t("取消")}
                  onConfirm={() => act(deleteAnnouncementAction(row.id), t("公告已刪除"))}
                >
                  <Button size="small" danger>{t("刪除")}</Button>
                </Popconfirm>
              </Space>
            </li>
          ))}
        </ul>
      </Space>
      <Modal
        open={draft !== null}
        title={draft?.id === undefined ? t("新增公告") : t("編輯公告")}
        width={680}
        destroyOnHidden
        maskClosable={false}
        // While a save is running the dialog cannot be dismissed, so a late answer never closes a draft started afterwards.
        closable={!busy}
        keyboard={!busy}
        okText={t("儲存")}
        cancelText={t("取消")}
        okButtonProps={{ disabled: !ready, loading: busy }}
        cancelButtonProps={{ disabled: busy }}
        onOk={save}
        onCancel={close}
      >
        {draft && (
          <Space orientation="vertical" style={{ width: "100%" }}>
            <label className={styles.bannerSwitch}>
              <Switch checked={draft.banner} onChange={(banner) => setDraft({ ...draft, banner })} />
              <span>{t("顯示在頁首（只顯示最新一則，使用者可以關閉）")}</span>
            </label>
            <Tabs
              items={announcementLocales.map((language) => ({
                key: language,
                label: language === "zh-Hant" ? t("繁體中文（必填）") : languageName[language],
                forceRender: true,
                children: (
                  <Space orientation="vertical" style={{ width: "100%" }}>
                    <Input
                      aria-label={`${t("標題")} (${languageName[language]})`}
                      placeholder={t("標題")}
                      maxLength={maxAnnouncementTitle}
                      value={draft.title[language]}
                      onChange={(event) => change("title", language, event.target.value)}
                    />
                    <Input.TextArea
                      aria-label={`${t("內文")} (${languageName[language]})`}
                      placeholder={t("內文")}
                      rows={10}
                      maxLength={maxAnnouncementBody}
                      showCount
                      value={draft.body[language]}
                      onChange={(event) => change("body", language, event.target.value)}
                    />
                  </Space>
                ),
              }))}
            />
            <Typography.Text type="secondary">{t("內文可用 Markdown 格式：標題、清單、粗體、連結、表格。")}</Typography.Text>
            {!ready && <Typography.Text type="secondary">{t("繁體中文的標題與內文為必填，才能儲存。")}</Typography.Text>}
          </Space>
        )}
      </Modal>
    </div>
  );
}
