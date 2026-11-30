"use client";

import { useEffect } from "react";
import Link from "next/link";
import { CloseOutlined, NotificationOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { useAnnouncementStatus } from "./announcement-status";

/**
 * The newest header announcement, right under the top bar. Closing it is remembered for that announcement and that
 * edit of it, so an edited announcement shows again; see AnnouncementStatusProvider.
 */
export function AnnouncementBanner() {
  const { t } = useI18n();
  const { status, dismiss } = useAnnouncementStatus();
  const banner = status.banner;
  const shown = banner !== null;

  // Screens that size themselves from the space under the top bar (the Logs split view) measure it only on resize.
  useEffect(() => {
    window.dispatchEvent(new Event("resize"));
  }, [shown]);

  if (!banner) return null;
  return (
    <div className="studio-announcement" role="region" aria-label={t("系統公告")}>
      <div className="studio-announcement-inner">
        <button type="button" className="studio-announcement-close" aria-label={t("關閉公告")} onClick={() => dismiss(banner.version)}>
          <CloseOutlined aria-hidden="true" />
        </button>
        <NotificationOutlined className="studio-announcement-icon" aria-hidden="true" />
        <Link className="studio-announcement-text" href="/announcements" title={banner.text}>{banner.text}</Link>
      </div>
    </div>
  );
}
