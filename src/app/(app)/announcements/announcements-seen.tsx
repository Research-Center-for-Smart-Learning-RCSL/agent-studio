"use client";

import { useEffect } from "react";
import { markAnnouncementsSeenAction } from "../../actions";

/** Marks the shown announcements as read once the page is actually open, so a prefetch or a failed load never clears the dot. */
export function AnnouncementsSeen({ through }: { through: string }) {
  useEffect(() => {
    void markAnnouncementsSeenAction(through);
  }, [through]);
  return null;
}
