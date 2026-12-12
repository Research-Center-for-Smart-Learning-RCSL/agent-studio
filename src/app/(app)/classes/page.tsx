import Link from "next/link";
import { notFound } from "next/navigation";
import { canOpenClasses } from "@/lib/access";
import { requireUser } from "@/lib/authz";
import { listClasses } from "@/lib/classes";
import { getTranslator } from "@/lib/i18n-server";
import { NewClassButton } from "./new-class-button";
import styles from "./classes.module.css";

export default async function ClassesPage(props: PageProps<"/classes">) {
  const user = await requireUser();
  if (!canOpenClasses(user)) notFound();
  const t = await getTranslator();
  const { all } = await props.searchParams;
  // Only an administrator can ask for every class; for anyone else the parameter changes nothing.
  const scope = user.isAdmin && all === "1" ? "all" : "mine";
  const rows = await listClasses(user, scope);
  const archivedRows = await listClasses(user, scope, "archived");
  return (
    <section className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>{t("班級")}</h1>
        {user.isAdmin && (
          <nav className={styles.scope} aria-label={t("班級範圍")}>
            <Link className={styles.scopeLink} href="/classes" aria-current={scope === "mine" ? "page" : undefined}>{t("我的班級")}</Link>
            <Link className={styles.scopeLink} href="/classes?all=1" aria-current={scope === "all" ? "page" : undefined}>{t("全部班級")}</Link>
          </nav>
        )}
        <NewClassButton />
      </header>
      {rows.length === 0 ? (
        <p className={styles.empty}>{scope === "all" ? t("還沒有任何班級。") : t("你還沒有班級。按「新增班級」開始。")}</p>
      ) : (
        <ul className={styles.list}>
          {rows.map((row) => (
            <li key={row.id}>
              <Link className={styles.card} href={`/classes/${row.id}`}>
                <h2 className={styles.name}>{row.name}</h2>
                <p className={styles.meta}>{t("{0} 位學生，已綁定 {1} 位", [row.students, row.bound])}</p>
                <p className={styles.meta}>{t("班級代碼")} <span className={styles.code}>{row.classCode}</span></p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {archivedRows.length > 0 && (
        // Closed by default: they are rarely needed, but a teacher who archived one by mistake must be able to find it.
        <details className={styles.archived}>
          <summary className={styles.archivedSummary}>{t("已封存的班級（{0}）", [archivedRows.length])}</summary>
          <ul className={styles.list}>
            {archivedRows.map((row) => (
              <li key={row.id}>
                <Link className={styles.card} href={`/classes/${row.id}?tab=settings`}>
                  <h2 className={styles.name}>{row.name}</h2>
                  <p className={styles.meta}>{t("{0} 位學生，已綁定 {1} 位", [row.students, row.bound])}</p>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
