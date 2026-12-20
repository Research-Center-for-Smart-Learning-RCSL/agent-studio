import "server-only";
import { db } from "@/db/client";
import { auditEvents } from "@/db/schema";
import { getClass, type ClassViewer } from "./classes";
import { agentThresholdMap, reportRows, thresholdsFor, type StudentState } from "./class-report";
import { classReportSheets, reportFileName, taipeiMinute } from "./class-report-sheet";
import { statsAgents } from "./class-stats-agents";
import { getClassUsage } from "./class-usage";
import { xlsx } from "./xlsx";

type Translate = (key: string, values?: unknown[]) => string;

export type ClassExport =
  | { status: "ok"; bytes: Uint8Array; fileName: string }
  /** Not a teacher of the class: the same answer as for a class that does not exist. */
  | { status: "notFound" }
  /** An agent the class's statistics do not cover: never a file of another class's agent, nor of everything instead. */
  | { status: "badAgent" }
  /** Logs could not say what the students did; a file of zeros would say they did nothing. */
  | { status: "unavailable"; reason: "unconfigured" | "unavailable" | "tooLarge" | "rejected" };

/**
 * The results tab as a workbook, from the same figures the tab shows, on every agent or on the one `agentId` names. The download is written to the audit log with the
 * counts and no names, before the bytes are returned: a file of students' names that leaves unrecorded is not let out.
 */
export async function exportClassResults(viewer: ClassViewer, classId: string, t: Translate, agentId: string | null = null, now: Date = new Date()): Promise<ClassExport> {
  const found = await getClass(viewer, classId);
  if (!found) return { status: "notFound" };
  const agents = await statsAgents(classId);
  const agent = agentId === null ? null : agents.find((entry) => entry.id === agentId);
  if (agent === undefined) return { status: "badAgent" };
  const usage = await getClassUsage(viewer, classId);
  if (!usage) return { status: "notFound" };
  if (usage.status !== "ok") return { status: "unavailable", reason: usage.status };

  const settings = { ...found, agentThresholds: agentThresholdMap(agents) };
  const rows = reportRows(usage.students, settings, agent?.id ?? null);
  const { redThreshold, yellowThreshold } = agent ? thresholdsFor(settings, agent.id) : found;
  const exportedAt = taipeiMinute(now);
  const bytes = xlsx(
    classReportSheets(
      {
        className: found.name,
        statsFrom: found.statsFrom,
        statsTo: found.statsTo,
        redThreshold,
        yellowThreshold,
        countedInputs: found.countedInputs,
        agent: agent ? { name: agent.name, projectName: agent.projectName, own: agent.thresholds !== null } : null,
        rows,
        noAgents: usage.noAgents,
        exportedAt,
      },
      t,
    ),
  );
  const counts: Record<StudentState, number> = { ready: 0, unbound: 0, noAccount: 0, noAgents: 0, notAssigned: 0 };
  for (const row of rows) counts[row.state]++;
  await db.insert(auditEvents).values({
    actor: viewer.email,
    action: "class.results_export",
    targetType: "class",
    targetId: classId,
    detail: { rows: rows.length, ...counts, ...(agent ? { agent: agent.id } : {}) },
  });
  return { status: "ok", bytes, fileName: reportFileName(found.name, exportedAt, t, agent?.name ?? null) };
}
