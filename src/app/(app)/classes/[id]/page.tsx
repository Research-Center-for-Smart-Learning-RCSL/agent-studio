import Link from "next/link";
import { notFound } from "next/navigation";
import { canOpenClasses } from "@/lib/access";
import { requireUser } from "@/lib/authz";
import { listAssignableAgents, listAssignedAgents } from "@/lib/class-agents";
import { listStudentAgents } from "@/lib/class-student-agents";
import { listTeachers } from "@/lib/class-teachers";
import { getClass } from "@/lib/classes";
import { agentThresholdMap, matrixAttainment, matrixRows, reportRows, thresholdsFor } from "@/lib/class-report";
import { listStatsAgents } from "@/lib/class-stats-agents";
import { getClassUsage } from "@/lib/class-usage";
import { getTranslator } from "@/lib/i18n-server";
import { listRoster } from "@/lib/roster";
import { ClassTabs, tabFrom } from "./class-tabs";
import { AgentsPanel } from "./agents-panel";
import { ResultsPanel } from "./results-panel";
import { RosterPanel } from "./roster-panel";
import { SettingsPanel } from "./settings-panel";
import styles from "../classes.module.css";

export default async function ClassPage(props: PageProps<"/classes/[id]">) {
  const user = await requireUser();
  if (!canOpenClasses(user)) notFound();
  const { id } = await props.params;
  // A class the person does not teach looks the same as one that does not exist.
  const row = await getClass(user, id);
  if (!row) notFound();
  const t = await getTranslator();
  const search = await props.searchParams;
  const tab = tabFrom(search.tab);
  const archived = row.archivedAt !== null;
  // Logs is asked only for this tab. The class was read for this person a moment ago; losing it between the two reads looks like it never existed.
  const usage = tab === "results" ? await getClassUsage(user, row.id) : null;
  if (tab === "results" && !usage) notFound();
  const statsAgents = tab === "results" || tab === "settings" ? await listStatsAgents(user, row.id) : [];
  // With no agent to compare there is no comparison, and no selector to leave it by: the overview stands in.
  const matrixView = search.view === "matrix" && statsAgents.length > 0;
  // The comparison already holds every agent, so an agent named beside it is not a scope.
  const wantedAgent = !matrixView && typeof search.agent === "string" && search.agent !== "" ? search.agent : null;
  const scoped = wantedAgent === null ? null : (statsAgents.find((agent) => agent.id === wantedAgent) ?? null);
  const reportSettings = { ...row, agentThresholds: agentThresholdMap(statsAgents) };
  const shownThresholds = scoped ? thresholdsFor(reportSettings, scoped.id) : row;
  const agentIds = statsAgents.map((agent) => agent.id);
  const matrixRowsOk = matrixView && usage?.status === "ok" ? matrixRows(usage.students, reportSettings, agentIds) : null;
  const matrixData = matrixView ? { rows: matrixRowsOk ?? [], attainment: matrixRowsOk ? matrixAttainment(matrixRowsOk, agentIds) : {} } : null;
  return (
    <section className={`${styles.page} class-detail`}>
      {/* One row, like the Logs page: the way back, the name, and its facts boxed apart from the name. */}
      <div className={styles.classHead}>
        <Link className={styles.back} href="/classes">{t("返回班級列表")}</Link>
        <h1 className={styles.title}>{row.name}</h1>
        <dl className={styles.classFacts}>
          <div><dt>{t("班級代碼")}</dt><dd className={styles.code}>{row.classCode}</dd></div>
          <div><dt>{t("學生")}</dt><dd>{t("{0} 位學生，已綁定 {1} 位", [row.students, row.bound])}</dd></div>
        </dl>
      </div>
      {archived && <p className={styles.archivedNote} role="status">{t("這個班級已封存，名單與設定不能修改。可以在「設定」分頁恢復。")}</p>}
      <ClassTabs classId={row.id} active={tab} labels={{ roster: t("名單"), agents: t("Agent 指派"), results: t("互動統計"), settings: t("班級設定") }} label={t("班級內容")} />
      {tab === "roster" && (
        <RosterPanel
          classId={row.id}
          students={await listRoster(user, row.id)}
          studentAgents={await listStudentAgents(user, row.id)}
          assignable={archived ? [] : await listAssignableAgents(user, row.id)}
          archived={archived}
        />
      )}
      {tab === "agents" && <AgentsPanel classId={row.id} archived={archived} assigned={await listAssignedAgents(user, row.id)} assignable={archived ? [] : await listAssignableAgents(user, row.id)} />}
      {tab === "results" && usage && (
        <ResultsPanel
          classId={row.id}
          agents={statsAgents.map(({ id, name, projectName, classWide, students, thresholds }) => ({ id, name, projectName, classWide, students, own: thresholds !== null }))}
          agentId={scoped?.id ?? null}
          matrix={matrixData}
          unknownAgent={wantedAgent !== null && scoped === null}
          ownThresholds={scoped?.thresholds != null}
          status={usage.status}
          noAgents={usage.status === "ok" && usage.noAgents}
          rows={usage.status === "ok" ? reportRows(usage.students, reportSettings, scoped?.id ?? null) : []}
          redThreshold={shownThresholds.redThreshold}
          yellowThreshold={shownThresholds.yellowThreshold}
          statsFrom={row.statsFrom}
          statsTo={row.statsTo}
          countedInputs={row.countedInputs}
        />
      )}
      {tab === "settings" && (
        <SettingsPanel
          classId={row.id}
          classCode={row.classCode}
          archived={archived}
          me={user.email}
          teachers={(await listTeachers(user, row.id)).map((entry) => ({ email: entry.email, name: entry.name }))}
          settings={{ name: row.name, redThreshold: row.redThreshold, yellowThreshold: row.yellowThreshold, statsFrom: row.statsFrom, statsTo: row.statsTo, countedInputs: row.countedInputs }}
          agents={statsAgents}
        />
      )}
    </section>
  );
}
