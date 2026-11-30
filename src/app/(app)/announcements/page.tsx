import { desc } from "drizzle-orm";
import { db } from "@/db/client";
import { announcements } from "@/db/schema";
import { latestChange, pickText, wasUpdated } from "@/lib/announcements";
import { requireUser } from "@/lib/authz";
import { adminContactEmail } from "@/lib/contact";
import { formatTaipei } from "@/lib/format-time";
import { getLocale, getTranslator } from "@/lib/i18n-server";
import { DirectoryRobot } from "../directory-robot";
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
      <header className={styles.header}>
        <h1 className={styles.title}>{t("系統公告")}</h1>
        <div className={styles.aside}>
          <aside className={styles.contact} aria-label={t("聯絡管理員")}>
            {/* Plain SVG: the antd icon components need client context and cannot render in a server page. */}
            <svg className={styles.contactIcon} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="m3.5 7 8.5 6.5L20.5 7" />
            </svg>
            <span className={styles.contactText}>
              <span className={styles.contactLabel}>{t("有問題嗎？請聯絡管理員")}</span>
              <a className={styles.contactMail} href={`mailto:${adminContactEmail}`}>{adminContactEmail}</a>
            </span>
          </aside>
          <DirectoryRobot variant="announcements" size="compact" />
        </div>
      </header>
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
