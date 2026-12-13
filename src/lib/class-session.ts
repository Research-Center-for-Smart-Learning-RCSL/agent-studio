import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { classAgents, classes, roster, rosterAgents } from "@/db/schema";
import { usableAgents, type UsableAgent } from "./account-agents";
import { CLASS_CODE_PATTERN } from "./class-code";
import { MAX_STUDENT_NO, normalizeStudentNo } from "./roster-import";

/** A class code is typed on a tablet, so case and surrounding spaces do not matter. A number is kept as the roster keeps it. */
export const classSessionSchema = z.object({
  classCode: z.string().max(64),
  studentNo: z.string().max(256).optional(),
});

export type ClassSession =
  | { status: "ok"; class: { id: string; name: string }; student?: { id: string }; agents: UsableAgent[] }
  | { status: "unknown_class" }
  | { status: "unknown_student" };

/**
 * Whether a class code, and optionally a student number, name a class and one of its students, and which agents they
 * may use. Without a number a tablet is only entering the class and gets the agents of the class; with one it also
 * gets the agents given to that student by name. The ids are what a device carries from then on, so a report does not
 * depend on a code that a teacher may reset or on a number that is given to someone else after a student is removed.
 * A name is never returned, so a shared tablet cannot show the roster. A student with no account bound is valid: a
 * robot needs none.
 */
export async function checkClassSession({ classCode, studentNo }: z.infer<typeof classSessionSchema>): Promise<ClassSession> {
  const code = classCode.trim().toUpperCase();
  if (!CLASS_CODE_PATTERN.test(code)) return { status: "unknown_class" };
  const [found] = await db.select({ id: classes.id, name: classes.name, archivedAt: classes.archivedAt }).from(classes).where(eq(classes.classCode, code)).limit(1);
  if (!found || found.archivedAt) return { status: "unknown_class" };

  let student: { id: string } | undefined;
  if (studentNo !== undefined) {
    const no = normalizeStudentNo(studentNo);
    if (!no || no.length > MAX_STUDENT_NO) return { status: "unknown_student" };
    [student] = await db
      .select({ id: roster.id })
      .from(roster)
      .where(and(eq(roster.classId, found.id), eq(roster.studentNo, no), isNull(roster.removedAt)))
      .limit(1);
    if (!student) return { status: "unknown_student" };
  }

  const [ofClass, ofStudent] = await Promise.all([
    db.select({ id: classAgents.agentId }).from(classAgents).where(eq(classAgents.classId, found.id)),
    student ? db.select({ id: rosterAgents.agentId }).from(rosterAgents).where(eq(rosterAgents.rosterId, student.id)) : Promise.resolve([]),
  ]);
  const agents = await usableAgents([...new Set([...ofClass, ...ofStudent].map((row) => row.id))]);
  return { status: "ok", class: { id: found.id, name: found.name }, ...(student && { student }), agents };
}
