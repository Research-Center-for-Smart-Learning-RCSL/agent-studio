"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CloseOutlined, NotificationOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";

const storageKey = "agent-studio:announcement-dismissed";

/**
 * The newest header announcement, right under the top bar. Closing it is remembered per announcement and per edit,
 * so an edited announcement shows again. It is rendered on the server and hidden after mount, so a viewer who has
 * not closed it never sees it pop in.
 */
export function AnnouncementBanner({ version, text }: { version: string; text: string }) {
  const { t } = useI18n();
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(storageKey) === version) queueMicrotask(() => setHidden(true));
    } catch {
      // Storage can be blocked; the banner then stays until the page is reloaded.
    }
  }, [version]);

  if (hidden) return null;
  return (
    <div className="studio-announcement" role="region" aria-label={t("公告")}>
      <NotificationOutlined className="studio-announcement-icon" aria-hidden="true" />
      <Link className="studio-announcement-text" href="/announcements">{text}</Link>
      <button
        type="button"
        className="studio-announcement-close"
        aria-label={t("關閉公告")}
        onClick={() => {
          try {
            localStorage.setItem(storageKey, version);
          } catch {
            // Closing still works for this page view.
          }
          setHidden(true);
        }}
      >
        <CloseOutlined aria-hidden="true" />
      </button>
    </div>
  );
}
