"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { currentStatus, dismissedCookie, noAnnouncementStatus, parseAnnouncementStatus, type AnnouncementStatus } from "@/lib/announcement-shared";

type Value = { status: AnnouncementStatus; dismiss: (version: string) => void };

const Context = createContext<Value>({ status: noAnnouncementStatus, dismiss: () => {} });

export const useAnnouncementStatus = () => useContext(Context);

/** A tab left open for hours should still learn about a new announcement, but not more often than this. */
const refreshAfterMs = 30_000;
const pollEveryMs = 5 * 60_000;

/**
 * Holds the unread dot and the header banner. The layout computes them on the server, but a layout is not rendered again
 * while the person moves around the app, so the page asks the server again when the tab regains focus and every few minutes.
 * `renderId` is different for every server render, which is how a newer render is told apart from an older poll even when
 * both say the same thing.
 */
export function AnnouncementStatusProvider({ initial, renderId, children }: { initial: AnnouncementStatus; renderId: string; children: ReactNode }) {
  const [polled, setPolled] = useState<{ renderId: string; status: AnnouncementStatus } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const renderRef = useRef(renderId);

  useEffect(() => {
    renderRef.current = renderId;
  }, [renderId]);

  useEffect(() => {
    let last = Date.now();
    let live = true;
    const load = async () => {
      last = Date.now();
      // The answer belongs to the render that was current when it was asked for, not to whichever is current when it arrives.
      const askedDuring = renderRef.current;
      try {
        const response = await fetch("/api/announcements/status", { cache: "no-store", headers: { accept: "application/json" } });
        if (!response.ok) return;
        const status = parseAnnouncementStatus(await response.json());
        if (live && status) setPolled({ renderId: askedDuring, status });
      } catch {
        // Offline or signed out: keep what is shown.
      }
    };
    const check = () => {
      if (document.visibilityState === "visible" && Date.now() - last > refreshAfterMs) void load();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, pollEveryMs);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.clearInterval(timer);
    };
  }, []);

  const value: Value = {
    status: currentStatus({ initial, renderId, polled, dismissed }),
    dismiss: (version) => {
      // A cookie, not local storage, so the server leaves the banner out and a closed one never flashes on a reload.
      const secure = window.location.protocol === "https:" ? "; secure" : "";
      document.cookie = `${dismissedCookie}=${version}; path=/; max-age=31536000; samesite=lax${secure}`;
      setDismissed(version);
    },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
