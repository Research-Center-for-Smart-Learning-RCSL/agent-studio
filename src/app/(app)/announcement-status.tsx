"use client";

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { dismissedCookie, noAnnouncementStatus, parseAnnouncementStatus, type AnnouncementStatus } from "@/lib/announcement-shared";

type Value = { status: AnnouncementStatus; dismiss: (version: string) => void };

const Context = createContext<Value>({ status: noAnnouncementStatus, dismiss: () => {} });

export const useAnnouncementStatus = () => useContext(Context);

/** A tab left open for hours should still learn about a new announcement, but not more often than this. */
const refreshAfterMs = 30_000;
const pollEveryMs = 5 * 60_000;

/**
 * Holds the unread dot and the header banner. The layout computes them on the server, but a layout is not rendered again
 * while the person moves around the app, so the page asks the server again when the tab regains focus and every few minutes.
 */
export function AnnouncementStatusProvider({ initial, children }: { initial: AnnouncementStatus; children: ReactNode }) {
  const initialKey = JSON.stringify(initial);
  const [polled, setPolled] = useState<{ key: string; status: AnnouncementStatus } | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const keyRef = useRef(initialKey);

  useEffect(() => {
    keyRef.current = initialKey;
  }, [initialKey]);

  useEffect(() => {
    let last = Date.now();
    let live = true;
    const load = async () => {
      last = Date.now();
      try {
        const response = await fetch("/api/announcements/status", { cache: "no-store", headers: { accept: "application/json" } });
        if (!response.ok) return;
        const status = parseAnnouncementStatus(await response.json());
        if (live && status) setPolled({ key: keyRef.current, status });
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

  // A newer server render (after a save, or after the announcements page marks them read) wins over an older poll.
  const base = polled && polled.key === initialKey ? polled.status : initial;
  const status = base.banner && base.banner.version === dismissed ? { ...base, banner: null } : base;
  const value: Value = {
    status,
    dismiss: (version) => {
      // A cookie, not local storage, so the server leaves the banner out and a closed one never flashes on a reload.
      document.cookie = `${dismissedCookie}=${version}; path=/; max-age=31536000; samesite=lax`;
      setDismissed(version);
    },
  };
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
