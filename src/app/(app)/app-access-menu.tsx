import { appAccessChoice } from "@/lib/app-access";
import { getTranslator } from "@/lib/i18n-server";
import { AppAccessControl } from "../app-access-control";

/** The header's way to change how the person appears in the chat app; nothing at all for anyone who has no choice. */
export async function AppAccessMenu({ email }: { email: string }) {
  const choice = await appAccessChoice(email);
  if (!choice) return null;
  const t = await getTranslator();
  return (
    <details className="studio-app-access">
      <summary className="studio-button">{t("執行環境身分")}</summary>
      <div className="studio-app-access-panel">
        <AppAccessControl mode={choice.mode} />
      </div>
    </details>
  );
}
