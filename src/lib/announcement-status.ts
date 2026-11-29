import "server-only";
import { desc, eq, gt } from "drizzle-orm";
import { db } from "@/db/client";
import { announcements, users } from "@/db/schema";
import { bannerVersion, noAnnouncementStatus, type AnnouncementStatus } from "./announcement-shared";
import { hasUnread, pickText } from "./announcements";
import type { Locale } from "./i18n";
import { logEvent, shortMessage } from "./request-log";

/** Whether anything is unread for this person, and the header banner they have not closed. Throws when the database does. */
export async function readAnnouncementStatus(email: string, locale: Locale, dismissedVersion: string | undefined): Promise<AnnouncementStatus> {
  const [[banner], [me]] = await Promise.all([
    db
      .select({ id: announcements.id, title: announcements.title, updatedAt: announcements.updatedAt })
      .from(announcements)
      .where(eq(announcements.banner, true))
      .orderBy(desc(announcements.publishedAt), desc(announcements.id))
      .limit(1),
    db.select({ seenAt: users.announcementsSeenAt }).from(users).where(eq(users.email, email)),
  ]);
  const seenAt = me?.seenAt ?? null;
  // Only announcements touched since the last visit can be unread, so the list read stays short.
  const recent = await db
    .select({ publishedAt: announcements.publishedAt, updatedAt: announcements.updatedAt })
    .from(announcements)
    .where(seenAt ? gt(announcements.updatedAt, seenAt) : undefined)
    .orderBy(desc(announcements.updatedAt))
    .limit(50);
  const text = banner ? pickText(banner.title, locale) : "";
  const version = banner ? bannerVersion(banner.id, banner.updatedAt) : "";
  return {
    unread: hasUnread(recent, seenAt),
    banner: banner && text && version !== dismissedVersion ? { version, text } : null,
  };
}

/**
 * The same for a page render. A failure must not take the page down, since both the dot and the banner are only hints:
 * it logs and shows neither.
 */
export async function announcementStatus(email: string, locale: Locale, dismissedVersion: string | undefined): Promise<AnnouncementStatus> {
  try {
    return await readAnnouncementStatus(email, locale, dismissedVersion);
  } catch (error) {
    logEvent("announcement_status_failed", { message: shortMessage(error) });
    return noAnnouncementStatus;
  }
}
