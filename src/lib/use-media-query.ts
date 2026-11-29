"use client";
import { useSyncExternalStore } from "react";

/** Whether a media query matches now and as the window changes; false on the server and during hydration. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The width at and below which Studio lays out for a phone (the same breakpoint as the stylesheets). */
export const PHONE_QUERY = "(max-width: 640px)";
