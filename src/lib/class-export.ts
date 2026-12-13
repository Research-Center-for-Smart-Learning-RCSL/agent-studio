import "server-only";
import { db } from "@/db/client";
import { auditEvents } from "@/db/schema";
import { getClass, type ClassViewer } from "./classes";
import { reportRows, type StudentState } from "./class-report";
import { classReportSheets, reportFileName, taipeiMinute } from "./class-report-sheet";
import { getClassUsage } from "./class-usage";
import { xlsx } from "./xlsx";

type Translate = (key: string, values?: unknown[]) => string;

export type ClassExport =
  | { status: "ok"; bytes: Uint8Array; fileName: string }
  /** Not a teacher of the class: the same answer as for a class that does not exist. */
  | { status: "notFound" }
  /** Logs could not say what the students did; a file of zeros would say they did nothing. */
  | { status: "unavailable"; reason: "unconfigured" | "unavailable" | "tooLarge" | "rejected" };

/**
 * The results tab as a workbook, from the same figures the tab shows. The download is written to the audit log with the
 * counts and no names, before the bytes are returned: a file of students' names that leaves unrecorded is not let out.
 */
export async function exportClassResults(viewer: ClassViewer, classId: string, t: Translate, now: Date = new Date()): Promise<ClassExport> {
  const found = await getClass(viewer, classId);
  if (!found) return { status: "notFound" };
  const usage = await getClassUsage(viewer, classId);
  if (!usage) return { status: "notFound" };
  if (usage.status !== "ok") return { status: "unavailable", reason: usage.status };

  const rows = reportRows(usage.students, found);
  const exportedAt = taipeiMinute(now);
  const bytes = xlsx(
    classReportSheets(
      { className: found.name, statsFrom: found.statsFrom, statsTo: found.statsTo, redThreshold: found.redThreshold, yellowThreshold: found.yellowThreshold, countedInputs: found.countedInputs, rows, noAgents: usage.noAgents, exportedAt },
      t,
    ),
  );
  const counts: Record<StudentState, number> = { ready: 0, unbound: 0, noAccount: 0, noAgents: 0 };
  for (const row of rows) counts[row.state]++;
  await db.insert(auditEvents).values({
    actor: viewer.email,
    action: "class.results_export",
    targetType: "class",
    targetId: classId,
    detail: { rows: rows.length, ...counts },
  });
  return { status: "ok", bytes, fileName: reportFileName(found.name, exportedAt, t) };
}
