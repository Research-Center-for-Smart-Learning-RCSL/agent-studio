import "server-only";
import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classAgents, classes, roster, rosterAgents } from "@/db/schema";
import { usableAgents, type UsableAgent } from "./account-agents";
import { CLASS_CODE_PATTERN } from "./class-code";
import { MAX_STUDENT_NO, normalizeStudentNo } from "./roster-import";

export type ClassSession =
  | { status: "ok"; class: { name: string }; agents: UsableAgent[] }
  | { status: "unknown_class" }
  | { status: "unknown_student" };

export const refusalAction = "class_session.refused";
const MAX_TYPED_CODE = 32;

/** The code as a person types it: case and surrounding spaces do not matter. */
export const normalizeClassCode = (value: string) => value.trim().toUpperCase();

/**
 * Whether a tablet may enter a class, and as which student. Without a student number it is only entering the class and
 * gets the agents of the class; with one it also gets the agents given to that student by name. A name is never
 * returned, so a shared tablet cannot show the roster. A student who has not bound an account is valid: the robot
 * needs none.
 */
export async function checkClassSession(classCode: string, studentNo: string | undefined): Promise<ClassSession> {
  const code = normalizeClassCode(classCode);
  if (!CLASS_CODE_PATTERN.test(code)) return { status: "unknown_class" };
  const [found] = await db.select({ id: classes.id, name: classes.name, archivedAt: classes.archivedAt }).from(classes).where(eq(classes.classCode, code)).limit(1);
  if (!found || found.archivedAt) return { status: "unknown_class" };

  let studentId: string | null = null;
  if (studentNo !== undefined) {
    const no = normalizeStudentNo(studentNo);
    if (!no || no.length > MAX_STUDENT_NO) return { status: "unknown_student" };
    const [student] = await db
      .select({ id: roster.id })
      .from(roster)
      .where(and(eq(roster.classId, found.id), eq(roster.studentNo, no), sql`${roster.removedAt} is null`))
      .limit(1);
    if (!student) return { status: "unknown_student" };
    studentId = student.id;
  }

  const [ofClass, ofStudent] = await Promise.all([
    db.select({ id: classAgents.agentId }).from(classAgents).where(eq(classAgents.classId, found.id)),
    studentId ? db.select({ id: rosterAgents.agentId }).from(rosterAgents).where(eq(rosterAgents.rosterId, studentId)) : Promise.resolve([]),
  ]);
  const agents = await usableAgents([...new Set([...ofClass, ...ofStudent].map((row) => row.id))]);
  return { status: "ok", class: { name: found.name }, agents };
}

// Only refusals count: thirty students typing a number each is not an attack, a script trying numbers is. The limits
// are generous because a shared tablet or a school behind one address makes honest mistakes. The total across all
// callers bounds how many rows this can add to audit_events when the address cannot be trusted (it can be set by a
// caller on the LAN).
export const refusalLimits = { perAddress: { count: 120, minutes: 10 }, perCode: { count: 600, minutes: 60 }, total: { count: 3000, minutes: 60 } };

/** Whether this caller, or this class code, or everyone together, has used up the refusals allowed for now. */
export async function refusalsExhausted(address: string | null, code: string): Promise<boolean> {
  const { perAddress, perCode, total } = refusalLimits;
  const now = Date.now();
  const since = (minutes: number) => new Date(now - minutes * 60_000);
  const typed = normalizeClassCode(code).slice(0, MAX_TYPED_CODE);
  const [counts] = await db
    .select({
      address: sql<number>`count(*) filter (where ${auditEvents.createdAt} > ${since(perAddress.minutes)} and ${auditEvents.detail}->>'address' = ${address ?? "unknown"})`.mapWith(Number),
      code: sql<number>`count(*) filter (where ${auditEvents.createdAt} > ${since(perCode.minutes)} and ${auditEvents.detail}->>'code' = ${typed})`.mapWith(Number),
      total: sql<number>`count(*) filter (where ${auditEvents.createdAt} > ${since(total.minutes)})`.mapWith(Number),
    })
    .from(auditEvents)
    .where(and(eq(auditEvents.action, refusalAction), gt(auditEvents.createdAt, since(Math.max(perAddress.minutes, perCode.minutes, total.minutes)))));
  return counts.address >= perAddress.count || counts.code >= perCode.count || counts.total >= total.count;
}

export async function recordRefusal(address: string | null, code: string, status: "unknown_class" | "unknown_student") {
  await db.insert(auditEvents).values({
    actor: null,
    action: refusalAction,
    targetType: "class_session",
    targetId: status,
    detail: { address: address ?? "unknown", code: normalizeClassCode(code).slice(0, MAX_TYPED_CODE) },
  });
}
