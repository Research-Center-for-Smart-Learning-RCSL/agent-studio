"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canOpenClasses } from "@/lib/access";
import { ForbiddenError, requireUser } from "@/lib/authz";
import { applyRoster, previewRoster, removeStudent, RosterImportError } from "@/lib/roster";
import { MAX_IMPORT_ROWS, parseRosterText, type ParsedRow } from "@/lib/roster-import";
import { runAction } from "@/lib/run-action";

const idSchema = z.string().uuid();

async function teacher() {
  const user = await requireUser();
  if (!canOpenClasses(user)) throw new ForbiddenError();
  return user;
}

function rowsOf(text: string): ParsedRow[] {
  const { rows, tooMany } = parseRosterText(text);
  if (tooMany) throw new RosterImportError(`一次最多匯入 ${MAX_IMPORT_ROWS} 列`);
  if (rows.length === 0) throw new RosterImportError("沒有可匯入的列");
  return rows;
}

const refresh = (classId: string) => {
  revalidatePath(`/classes/${classId}`);
  revalidatePath("/classes");
};

/** Shows what pasting would do. Nothing is changed. */
export async function previewRosterAction(classId: string, text: string) {
  return runAction("previewRosterAction", async () => previewRoster(await teacher(), idSchema.parse(classId), rowsOf(text)));
}

export async function importRosterAction(classId: string, text: string) {
  return runAction("importRosterAction", async () => {
    const counts = await applyRoster(await teacher(), idSchema.parse(classId), rowsOf(text));
    refresh(classId);
    return counts;
  });
}

export async function addStudentAction(classId: string, studentNo: string, name: string) {
  return runAction("addStudentAction", async () => {
    const row: ParsedRow = { line: 1, studentNo: studentNo.trim(), name: name.trim() };
    // Adding by hand never renames: a number that is already there is a mistake to point out.
    const counts = await applyRoster(await teacher(), idSchema.parse(classId), [row], { existingIsError: true });
    refresh(classId);
    return counts;
  });
}

export async function removeStudentAction(classId: string, studentId: string) {
  return runAction("removeStudentAction", async () => {
    await removeStudent(await teacher(), idSchema.parse(classId), idSchema.parse(studentId));
    refresh(classId);
  });
}
