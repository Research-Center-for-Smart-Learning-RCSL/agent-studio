"use client";

import Link from "next/link";
import { BellOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { useAnnouncementStatus } from "./announcement-status";

/** The way into the announcements page from every page, beside the language switch; it carries the unread dot. */
export function AnnouncementLink() {
  const { t } = useI18n();
  const { status } = useAnnouncementStatus();
  const label = status.unread ? `${t("公告")} (${t("有新公告")})` : t("公告");
  return (
    <Link className="studio-announcement-link" href="/announcements" aria-label={label} title={label}>
      <BellOutlined aria-hidden="true" />
      {status.unread && <span className="studio-announcement-link-dot" aria-hidden="true" />}
    </Link>
  );
}
