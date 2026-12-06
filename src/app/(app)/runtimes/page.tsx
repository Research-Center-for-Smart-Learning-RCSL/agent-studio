import { notFound } from "next/navigation";
import { canOpenRuntimes } from "@/lib/access";
import { getTranslator } from "@/lib/i18n-server";
import { requireUser } from "@/lib/authz";
import { runtimes } from "@/lib/runtimes";
import { DirectoryRobot } from "../directory-robot";
import styles from "./runtimes.module.css";

export default async function RuntimesPage() {
  const user = await requireUser();
  if (!canOpenRuntimes(user)) notFound();
  const t = await getTranslator();
  const text = {
    web: { tag: t("網頁"), body: t("在瀏覽器直接執行 Agent。來源選擇「Studio」，就能使用在這裡建立的 Agent。"), action: t("開啟網站") },
    robot: { tag: t("實體機器人"), body: t("實體機器人使用的最新 App。"), action: t("前往下載最新 App") },
    tablet: { tag: t("平板"), body: t("平板使用的最新 App。"), action: t("前往下載最新 App") },
  } as const;
  const card = (runtime: (typeof runtimes)[number]) => (
    <li key={runtime.kind} className={styles.card}>
      <span className={styles.tag}>{text[runtime.kind].tag}</span>
      <h3 className={styles.name}>{runtime.name}</h3>
      <p className={styles.body}>{text[runtime.kind].body}</p>
      <a className={styles.link} href={runtime.href} target="_blank" rel="noopener noreferrer">
        {text[runtime.kind].action} <span aria-hidden="true">↗</span>
      </a>
    </li>
  );
  return (
    <section className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>{t("執行環境")}</h1>
        <DirectoryRobot variant="runtimes" size="compact" />
      </header>
      <p className={styles.lead}>{t("Agent 設定好之後，可以在下列環境執行。")}</p>
      <ul className={styles.list}>{runtimes.filter((runtime) => runtime.kind === "web").map(card)}</ul>
      {/* The robot and the tablet are both apps that are installed, so they sit together under one heading. */}
      <section className={styles.apps} aria-labelledby="runtime-apps">
        <h2 id="runtime-apps" className={styles.appsTitle}>{t("App 下載")}</h2>
        <ul className={styles.list}>{runtimes.filter((runtime) => runtime.kind !== "web").map(card)}</ul>
      </section>
    </section>
  );
}
