import Link from "next/link";
import { notFound } from "next/navigation";
import { canOpenClasses } from "@/lib/access";
import { requireUser } from "@/lib/authz";
import { getClass } from "@/lib/classes";
import { getTranslator } from "@/lib/i18n-server";
import { listRoster } from "@/lib/roster";
import { RosterPanel } from "./roster-panel";
import styles from "../classes.module.css";

export default async function ClassPage(props: PageProps<"/classes/[id]">) {
  const user = await requireUser();
  if (!canOpenClasses(user)) notFound();
  const { id } = await props.params;
  // A class the person does not teach looks the same as one that does not exist.
  const row = await getClass(user, id);
  if (!row) notFound();
  const t = await getTranslator();
  const students = await listRoster(user, row.id);
  return (
    <section className={styles.page}>
      <Link className={styles.back} href="/classes">{t("返回班級列表")}</Link>
      <h1 className={styles.title}>{row.name}</h1>
      <dl className={styles.facts}>
        <div><dt>{t("班級代碼")}</dt><dd className={styles.code}>{row.classCode}</dd></div>
        <div><dt>{t("學生")}</dt><dd>{t("{0} 位學生，已綁定 {1} 位", [row.students, row.bound])}</dd></div>
      </dl>
      <RosterPanel classId={row.id} students={students} />
    </section>
  );
}
