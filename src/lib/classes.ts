import "server-only";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classes, classTeachers } from "@/db/schema";
import { drawClassCode } from "./class-code-draw";
import type { ClassInputKind } from "./class-settings";

export type ClassViewer = { email: string; isAdmin: boolean };

export type ClassSummary = {
  id: string;
  name: string;
  classCode: string;
  createdAt: Date;
  archivedAt: Date | null;
  redThreshold: number;
  yellowThreshold: number;
  /** The reporting period as calendar dates (YYYY-MM-DD), both ends inclusive; null is open on that side. */
  statsFrom: string | null;
  statsTo: string | null;
  countedInputs: ClassInputKind[];
  /** Roster rows not removed, and how many of them have a Google account bound. */
  students: number;
  bound: number;
};

const summaryColumns = {
  id: classes.id,
  name: classes.name,
  classCode: classes.classCode,
  createdAt: classes.createdAt,
  archivedAt: classes.archivedAt,
  redThreshold: classes.redThreshold,
  yellowThreshold: classes.yellowThreshold,
  statsFrom: classes.statsFrom,
  statsTo: classes.statsTo,
  countedInputs: classes.countedInputs,
  // Written out with aliases: in a query without a join drizzle prints columns without their table, and inside these
  // subqueries a bare "id" would then mean the roster's id, not the class's.
  students: sql<number>`(select count(*)::int from roster r where r.class_id = "classes"."id" and r.removed_at is null)`,
  bound: sql<number>`(select count(*)::int from roster r where r.class_id = "classes"."id" and r.removed_at is null and r.bound_email is not null)`,
};

/**
 * The classes a person may see: those they teach, or every class for an administrator who asks for all. By default
 * archived classes are left out; `state: "archived"` lists only those. Newest first, since a teacher mostly works
 * with the class they made last.
 */
export async function listClasses(viewer: ClassViewer, scope: "mine" | "all", state: "active" | "archived" = "active"): Promise<ClassSummary[]> {
  const all = scope === "all" && viewer.isAdmin;
  const stateFilter = state === "archived" ? isNotNull(classes.archivedAt) : isNull(classes.archivedAt);
  const query = db.select(summaryColumns).from(classes);
  const rows = all
    ? await query.where(stateFilter).orderBy(sql`${classes.createdAt} desc`, asc(classes.name))
    : await query
        .innerJoin(classTeachers, eq(classTeachers.classId, classes.id))
        .where(and(eq(classTeachers.teacherEmail, viewer.email), stateFilter))
        .orderBy(sql`${classes.createdAt} desc`, asc(classes.name));
  return rows;
}

/** One class if the person may see it (they teach it, or they are an administrator), otherwise null. */
export async function getClass(viewer: ClassViewer, id: string): Promise<ClassSummary | null> {
  // The exact layout the database accepts for a uuid; anything else would make it raise instead of finding nothing.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const [row] = await db
    .select(summaryColumns)
    .from(classes)
    .where(
      and(
        eq(classes.id, id),
        viewer.isAdmin
          ? undefined
          : sql`exists (select 1 from ${classTeachers} where ${classTeachers.classId} = ${classes.id} and ${classTeachers.teacherEmail} = ${viewer.email})`,
      ),
    );
  return row ?? null;
}

function violatesClassCode(error: unknown): boolean {
  const pg = (error as { cause?: unknown })?.cause ?? error;
  return (pg as { code?: string; constraint?: string })?.code === "23505" && (pg as { constraint?: string }).constraint === "classes_class_code_uq";
}

/** Creates a class taught by its creator. A code already in use is drawn again; it is rare, so a few tries are plenty. */
export async function createClass(creator: ClassViewer, name: string): Promise<{ id: string; classCode: string }> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        const [row] = await tx.insert(classes).values({ name, createdBy: creator.email, classCode: await drawClassCode(tx) }).returning({ id: classes.id, classCode: classes.classCode });
        await tx.insert(classTeachers).values({ classId: row.id, teacherEmail: creator.email });
        await tx.insert(auditEvents).values({ actor: creator.email, action: "class.create", targetType: "class", targetId: row.id, detail: { name } });
        return row;
      });
    } catch (error) {
      if (!violatesClassCode(error)) throw error;
    }
  }
  throw new Error("無法產生班級代碼，請再試一次");
}
