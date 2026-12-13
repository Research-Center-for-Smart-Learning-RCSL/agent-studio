"use client";

import { useState, useTransition } from "react";
import { useI18n } from "@/lib/i18n-client";
import { setAppAccessAction } from "./app-access-actions";
import type { AppAccess } from "@/lib/app-access";
import { submitChoice } from "@/lib/app-access-flow";

/** The two ways a person with Studio access, who is also a student of a class, can appear in the chat app. */
export function AppAccessControl({ mode }: { mode: AppAccess }) {
  const { t, error } = useI18n();
  const [current, setCurrent] = useState<AppAccess>(mode);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const choose = (next: AppAccess) => {
    if (pending) return;
    start(async () => {
      const outcome = await submitChoice(current, next, setAppAccessAction);
      if (outcome.kind === "saved") {
        setCurrent(outcome.mode);
        setMessage({ ok: true, text: t("已儲存。執行環境最多需要 1 分鐘才會跟上。") });
      } else if (outcome.kind === "failed") {
        setMessage({ ok: false, text: error(outcome.error) });
      }
    });
  };

  const options: { value: AppAccess; label: string; hint: string }[] = [
    { value: "full", label: t("完整原權限"), hint: t("在執行環境可以使用你原本有權使用的所有 agent。") },
    { value: "class", label: t("班級內權限"), hint: t("在執行環境只能使用班級指派給你的 agent，和一般學生相同。") },
  ];

  return (
    <div className="app-access" data-mode={current}>
      <p className="app-access-title" id="app-access-title">{t("你在執行環境上的身分")}</p>
      <div role="radiogroup" aria-labelledby="app-access-title" className="app-access-options">
        {options.map((option) => (
          <label key={option.value} className="app-access-option">
            <input type="radio" name="app-access" value={option.value} checked={current === option.value} disabled={pending} onChange={() => choose(option.value)} />
            <span>
              <strong>{option.label}</strong>
              <span className="app-access-hint">{option.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="app-access-note">{t("只影響執行環境，你在 Studio 的權限不變。")}</p>
      {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "app-access-ok" : "app-access-error"}>{message.text}</p>}
    </div>
  );
}
