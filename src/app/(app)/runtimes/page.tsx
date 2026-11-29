import { getTranslator } from "@/lib/i18n-server";
import { requireUser } from "@/lib/authz";
import { runtimes } from "@/lib/runtimes";
import styles from "./runtimes.module.css";

export default async function RuntimesPage() {
  await requireUser();
  const t = await getTranslator();
  const text = {
    web: { tag: t("網頁"), body: t("在瀏覽器直接執行 Agent。來源選擇「Studio」，就能使用在這裡建立的 Agent。"), action: t("開啟網站") },
    robot: { tag: t("實體機器人"), body: t("實體機器人使用的最新 App。"), action: t("前往下載最新 App") },
    tablet: { tag: t("平板"), body: t("平板使用的最新 App。"), action: t("前往下載最新 App") },
  } as const;
  return (
    <section className={styles.page}>
      <h1 className={styles.title}>{t("執行環境")}</h1>
      <p className={styles.lead}>{t("Agent 設定好之後，可以在下列環境執行。")}</p>
      <ul className={styles.list}>
        {runtimes.map((runtime) => (
          <li key={runtime.kind} className={styles.card}>
            <span className={styles.tag}>{text[runtime.kind].tag}</span>
            <h2 className={styles.name}>{runtime.name}</h2>
            <p className={styles.body}>{text[runtime.kind].body}</p>
            <a className={styles.link} href={runtime.href} target="_blank" rel="noopener noreferrer">
              {text[runtime.kind].action} <span aria-hidden="true">↗</span>
            </a>
          </li>
        ))}
      </ul>
      <div className={styles.updates}>
        <h2 className={styles.updatesTitle}>{t("最近更新")}</h2>
        <p className={styles.date}>2026/11/29</p>
        <ul>
          <li>{t("agent.rcsl.online 的來源選項新增 Studio。")}</li>
          <li>{t("修正：school.rcsl.online 來源執行失敗。")}</li>
        </ul>
      </div>
    </section>
  );
}
