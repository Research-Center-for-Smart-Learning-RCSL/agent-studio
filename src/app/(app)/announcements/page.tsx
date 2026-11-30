import { desc } from "drizzle-orm";
import { db } from "@/db/client";
import { announcements } from "@/db/schema";
import { latestChange, pickText, wasUpdated } from "@/lib/announcements";
import { requireUser } from "@/lib/authz";
import { formatTaipei } from "@/lib/format-time";
import { getLocale, getTranslator } from "@/lib/i18n-server";
import { AnnouncementMarkdown } from "./announcement-markdown";
import { AnnouncementsSeen } from "./announcements-seen";
import styles from "./announcements.module.css";

export default async function AnnouncementsPage() {
  await requireUser();
  const [t, locale] = await Promise.all([getTranslator(), getLocale()]);
  const rows = await db.select().from(announcements).orderBy(desc(announcements.publishedAt), desc(announcements.id));
  const through = latestChange(rows);
  return (
    <section className={styles.page}>
      {through && <AnnouncementsSeen through={through.toISOString()} />}
      <h1 className={styles.title}>{t("系統公告")}</h1>
      {rows.length === 0 ? (
        <p className={styles.empty}>{t("目前沒有公告。")}</p>
      ) : (
        <ol className={styles.list}>
          {rows.map((row, index) => (
            <li key={row.id}>
              {/* The newest is open; older ones are folded and open on a click, with no script needed. */}
              <details className={styles.card} open={index === 0}>
                <summary className={styles.summary}>
                  <h2 className={styles.cardTitle}>{pickText(row.title, locale)}</h2>
                  <span className={styles.meta}>
                    <time dateTime={row.publishedAt.toISOString()}>{formatTaipei(row.publishedAt, locale, false)}</time>
                    {wasUpdated(row.publishedAt, row.updatedAt) && (
                      <> · {t("更新於")} <time dateTime={row.updatedAt.toISOString()}>{formatTaipei(row.updatedAt, locale, false)}</time></>
                    )}{" "}
                    <span className={styles.zone}>{t("（台北時間，UTC+8）")}</span>
                  </span>
                </summary>
                <div className={styles.body}><AnnouncementMarkdown text={pickText(row.body, locale)} /></div>
              </details>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
