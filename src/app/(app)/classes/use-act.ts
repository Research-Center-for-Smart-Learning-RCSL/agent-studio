"use client";

import { useTransition } from "react";
import { App } from "antd";
import { useRouter } from "next/navigation";
import { useI18n } from "@/lib/i18n-client";

/**
 * Runs a server action, shows a refusal as an error, and refreshes the page after a change. It must be used by a
 * component that is rendered inside <App>: antd's message is taken from the nearest App, and outside one it is empty.
 */
export function useAct() {
  const { error } = useI18n();
  const { message } = App.useApp();
  const router = useRouter();
  return async <T,>(promise: Promise<{ ok: true; data?: T } | { ok: false; error: string }>, options: { ok?: string; refresh?: boolean } = {}) => {
    const result = await promise;
    if (!result.ok) message.error(error(result.error));
    else {
      if (options.ok) message.success(options.ok);
      if (options.refresh !== false) router.refresh();
    }
    return result;
  };
}

/**
 * Refreshes the page and says when the new data has arrived. router.refresh() returns at once, so a screen that
 * changes its own state right after it shows the old data for a moment; `settle` runs in the same transition, so its
 * state change and the new data are shown together, and `pending` stays true until then.
 */
export function useRefresh() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const refresh = (settle?: () => void) =>
    start(() => {
      router.refresh();
      settle?.();
    });
  return { pending, refresh };
}
