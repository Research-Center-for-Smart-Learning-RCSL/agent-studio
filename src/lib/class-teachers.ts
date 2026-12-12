import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { auditEvents, classTeachers, users } from "@/db/schema";
import { ClassAdminError, lockClass, reachable } from "./class-admin";
import { TEACHER_PROBLEMS, teacherEmailSchema } from "./class-teacher-input";
import type { ClassViewer } from "./classes";

export type ClassTeacher = { email: string; name: string | null; addedAt: Date };

/** Everyone who teaches the class, earliest first. */
export async function listTeachers(viewer: ClassViewer, classId: string): Promise<ClassTeacher[]> {
  await reachable(viewer, classId);
  return db
    .select({ email: classTeachers.teacherEmail, name: users.name, addedAt: classTeachers.createdAt })
    .from(classTeachers)
    .innerJoin(users, eq(users.email, classTeachers.teacherEmail))
    .where(eq(classTeachers.classId, classId))
    .orderBy(asc(classTeachers.createdAt), asc(classTeachers.teacherEmail));
}

/**
 * Adds a teacher by email. The person must already have an account and be able to open the class pages at all (an
 * administrator, or someone with a membership): anyone else would be added to a class they could never see. Adding
 * someone who already teaches it changes nothing. An archived class refuses.
 */
export async function addTeacher(viewer: ClassViewer, classId: string, email: string): Promise<{ added: boolean; email: string }> {
  const target = teacherEmailSchema.safeParse(email);
  if (!target.success) throw new ClassAdminError(TEACHER_PROBLEMS.badEmail);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(TEACHER_PROBLEMS.archived);
    const eligible = await tx.execute(sql`
      select 1 from users u
      where u.email = ${target.data}
        and (u.is_admin or exists (select 1 from memberships m where m.user_email = u.email))`);
    if (eligible.rows.length === 0) throw new ClassAdminError(TEACHER_PROBLEMS.notEligible);
    const inserted = await tx.insert(classTeachers).values({ classId, teacherEmail: target.data }).onConflictDoNothing().returning({ email: classTeachers.teacherEmail });
    if (inserted.length === 0) return { added: false, email: target.data };
    // Staff emails are kept in the audit log, as for memberships; a student's name or number never is.
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "class.teacher_add", targetType: "class", targetId: classId, detail: { teacher: target.data } });
    return { added: true, email: target.data };
  });
}

/**
 * Removes a teacher. A class always keeps at least one, counted under the class lock so two teachers removing each
 * other at the same moment cannot leave it with none. A teacher may remove themselves while another remains.
 */
export async function removeTeacher(viewer: ClassViewer, classId: string, email: string): Promise<{ removed: boolean }> {
  const target = teacherEmailSchema.safeParse(email);
  if (!target.success) throw new ClassAdminError(TEACHER_PROBLEMS.badEmail);
  await reachable(viewer, classId);
  return db.transaction(async (tx) => {
    const current = await lockClass(tx, classId);
    if (current.archivedAt) throw new ClassAdminError(TEACHER_PROBLEMS.archived);
    const rows = await tx.select({ email: classTeachers.teacherEmail }).from(classTeachers).where(eq(classTeachers.classId, classId));
    if (!rows.some((row) => row.email === target.data)) return { removed: false };
    if (rows.length <= 1) throw new ClassAdminError(TEACHER_PROBLEMS.lastTeacher);
    await tx.delete(classTeachers).where(and(eq(classTeachers.classId, classId), eq(classTeachers.teacherEmail, target.data)));
    await tx.insert(auditEvents).values({ actor: viewer.email, action: "class.teacher_remove", targetType: "class", targetId: classId, detail: { teacher: target.data } });
    return { removed: true };
  });
}
