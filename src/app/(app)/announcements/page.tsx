import { desc } from "drizzle-orm";
import { db } from "@/db/client";
import { announcements } from "@/db/schema";
import { latestChange, pickText, wasUpdated } from "@/lib/announcements";
import { requireUser } from "@/lib/authz";
import { formatTaipei } from "@/lib/format-time";
import { getLocale, getTranslator } from "@/lib/i18n-server";
import { lastPlatformSync } from "@/lib/platform-sync";
import { AnnouncementsSeen } from "./announcements-seen";
import styles from "./announcements.module.css";

export default async function AnnouncementsPage() {
  await requireUser();
  const [t, locale] = await Promise.all([getTranslator(), getLocale()]);
  const [rows, synced] = await Promise.all([
    db.select().from(announcements).orderBy(desc(announcements.publishedAt), desc(announcements.id)),
    lastPlatformSync(),
  ]);
  const through = latestChange(rows);
  return (
    <section className={styles.page}>
      {through && <AnnouncementsSeen through={through.toISOString()} />}
      <h1 className={styles.title}>{t("系統公告")}</h1>
      <section className={styles.sync} aria-labelledby="announcement-sync">
        <h2 id="announcement-sync" className={styles.syncTitle}>{t("最近一次從 OpenAI 平台匯入")}</h2>
        {synced ? (
          <p className={styles.syncTime}><time dateTime={synced.toISOString()}>{formatTaipei(synced, locale, false)}</time> <span className={styles.zone}>{t("（台北時間，UTC+8）")}</span></p>
        ) : (
          <p className={styles.syncTime}>{t("尚未從 OpenAI 平台匯入")}</p>
        )}
        <p className={styles.syncNote}>{t("這是最新一個從 OpenAI 平台匯入的 Agent 版本的時間。每個 Agent 自己的匯入時間，可在它的版本紀錄中查看。")}</p>
      </section>
      {rows.length === 0 ? (
        <p className={styles.empty}>{t("目前沒有公告。")}</p>
      ) : (
        <ol className={styles.list}>
          {rows.map((row) => (
            <li key={row.id} className={styles.card}>
              <h2 className={styles.cardTitle}>{pickText(row.title, locale)}</h2>
              <p className={styles.meta}>
                <time dateTime={row.publishedAt.toISOString()}>{formatTaipei(row.publishedAt, locale, false)}</time>
                {wasUpdated(row.publishedAt, row.updatedAt) && (
                  <> · {t("更新於")} <time dateTime={row.updatedAt.toISOString()}>{formatTaipei(row.updatedAt, locale, false)}</time></>
                )}{" "}
                <span className={styles.zone}>{t("（台北時間，UTC+8）")}</span>
              </p>
              <p className={styles.body}>{pickText(row.body, locale)}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
