import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classAgents, classAgentThresholds, classes, roster, rosterAgents } from "@/db/schema";
import { newClassCode } from "./class-code";
import { SETTINGS_PROBLEMS, type ClassSettingsInput } from "./class-settings-input";
import { getClass, type ClassViewer } from "./classes";
import { ForbiddenError } from "./forbidden";

/** A refusal whose message is for the teacher: a fixed string that is a key of the translation dictionary. */
export class ClassAdminError extends Error {}

const ARCHIVED = "班級已封存，不能修改設定";

/** The class if the person teaches it or administers, otherwise a refusal that does not say whether it exists. */
export async function reachable(viewer: ClassViewer, classId: string) {
  const found = await getClass(viewer, classId);
  if (!found) throw new ForbiddenError();
  return found;
}

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The class row, locked until the transaction ends, so two changes to one class never interleave. */
export async function lockClass(tx: Tx, classId: string) {
  const [row] = await tx.select().from(classes).where(eq(classes.id, classId)).for("update");
  if (!row) throw new ForbiddenError();
  return row;
}

/** The agents a class's statistics cover, read inside the transaction that holds the class. */
async function statsAgentIds(tx: Tx, classId: string): Promise<Set<string>> {
  const ofClass = await tx.select({ agentId: classAgents.agentId }).from(classAgents).where(eq(classAgents.classId, classId));
  const ofStudents = await tx
    .select({ agentId: rosterAgents.agentId })
    .from(rosterAgents)
    .innerJoin(roster, eq(roster.id, rosterAgents.rosterId))
    .where(and(eq(roster.classId, classId), isNull(roster.removedAt)));
  return new Set([...ofClass, ...ofStudents].map((row) => row.agentId));
}

const sameThresholds = (a: readonly { agentId: string; redThreshold: number; yellowThreshold: number }[], b: typeof a) => {
  const key = (rows: typeof a) => JSON.stringify([...rows].sort((x, y) => (x.agentId < y.agentId ? -1 : 1)).map((r) => [r.agentId, r.redThreshold, r.yellowThreshold]));
  return key(a) === key(b);
};

/**
 * Changes the name, the thresholds, the reporting period, the input kinds that count and, when given, the class's own
 * thresholds for its agents. Those replace the stored ones as a whole, so the ones of an agent the class no longer has
 * go with the next save; an agent the class does not have refuses the change. An archived class refuses it.
 * Returns the names of the fields that changed; nothing is written, and no audit event, when none did.
 */
export async function updateClassSettings(viewer: ClassViewer, classId: string, input: ClassSettingsInput): Promise<{ changed: string[] }> {
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(ARCHIVED);
    const wanted = input.agentThresholds;
    let thresholdsDiffer = false;
    if (wanted) {
      const inClass = await statsAgentIds(tx, classId);
      if (wanted.some((entry) => !inClass.has(entry.agentId))) throw new ClassAdminError(SETTINGS_PROBLEMS.agentOutOfClass);
      const stored = await tx.select().from(classAgentThresholds).where(eq(classAgentThresholds.classId, classId));
      thresholdsDiffer = !sameThresholds(stored, wanted);
    }
    const changed = (
      [
        ["name", current.name !== input.name],
        ["redThreshold", current.redThreshold !== input.redThreshold],
        ["yellowThreshold", current.yellowThreshold !== input.yellowThreshold],
        ["statsFrom", current.statsFrom !== input.statsFrom],
        ["statsTo", current.statsTo !== input.statsTo],
        ["countedInputs", JSON.stringify(current.countedInputs) !== JSON.stringify(input.countedInputs)],
        ["agentThresholds", thresholdsDiffer],
      ] as const
    )
      .filter(([, differs]) => differs)
      .map(([field]) => field);
    if (changed.length === 0) return { changed };
    await tx
      .update(classes)
      .set({ name: input.name, redThreshold: input.redThreshold, yellowThreshold: input.yellowThreshold, statsFrom: input.statsFrom, statsTo: input.statsTo, countedInputs: input.countedInputs })
      .where(eq(classes.id, classId));
    if (wanted && thresholdsDiffer) {
      await tx.delete(classAgentThresholds).where(eq(classAgentThresholds.classId, classId));
      if (wanted.length > 0) await tx.insert(classAgentThresholds).values(wanted.map((entry) => ({ classId, ...entry })));
    }
    // The fields that changed, not their values: a class name is the only text among them and the audit log keeps no more of it than creating did.
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "class.update", targetType: "class", targetId: classId, detail: { changed } });
    return { changed };
  });
}

function violatesClassCode(error: unknown): boolean {
  const pg = (error as { cause?: unknown })?.cause ?? error;
  return (pg as { code?: string; constraint?: string })?.code === "23505" && (pg as { constraint?: string }).constraint === "classes_class_code_uq";
}

/**
 * Draws a new class code. The old one stops working at once: a tablet that still has it gets a refusal and must be
 * given the new code. A code already in use is drawn again; it is rare, so a few tries are plenty.
 */
export async function resetClassCode(viewer: ClassViewer, classId: string): Promise<{ classCode: string }> {
  await reachable(viewer, classId);
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const current = await lockClass(tx, classId);
        if (current.archivedAt) throw new ClassAdminError(ARCHIVED);
        const classCode = newClassCode();
        await tx.update(classes).set({ classCode }).where(eq(classes.id, classId));
        await tx.insert(auditEvents).values({ actor: viewer.email, action: "class.reset_code", targetType: "class", targetId: classId, detail: {} });
        return { classCode };
      });
    } catch (error) {
      if (!violatesClassCode(error)) throw error;
    }
  }
  throw new ClassAdminError("無法產生班級代碼，請再試一次");
}

/** Archives or restores a class. Asking for the state it is already in changes nothing. */
export async function setClassArchived(viewer: ClassViewer, classId: string, archived: boolean): Promise<{ changed: boolean }> {
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if ((current.archivedAt !== null) === archived) return { changed: false };
    await tx.update(classes).set({ archivedAt: archived ? new Date() : null }).where(eq(classes.id, classId));
    await tx.insert(auditEvents).values({ actor: viewer.email, action: archived ? "class.archive" : "class.restore", targetType: "class", targetId: classId, detail: {} });
    return { changed: true };
  });
}
