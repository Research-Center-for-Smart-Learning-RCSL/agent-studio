"use client";

import Link from "next/link";
import { NotificationOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { useAnnouncementStatus } from "./announcement-status";

/** The way into the announcements page from every page, beside the language switch; it carries the unread dot. */
export function AnnouncementLink() {
  const { t } = useI18n();
  const { status } = useAnnouncementStatus();
  const name = t("系統公告");
  return (
    <Link className="studio-announcement-link" href="/announcements" aria-label={status.unread ? `${name} (${t("有新公告")})` : undefined}>
      <span className="studio-announcement-link-icon" aria-hidden="true">
        <NotificationOutlined />
        {status.unread && <span className="studio-announcement-link-dot" />}
      </span>
      <span>{name}</span>
    </Link>
  );
}
