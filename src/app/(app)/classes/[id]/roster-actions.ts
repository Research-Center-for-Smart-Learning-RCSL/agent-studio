"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { issueInvites, resetBindings } from "@/lib/class-invites";
import { applyRoster, previewRoster, removeStudent, RosterImportError } from "@/lib/roster";
import { MAX_IMPORT_ROWS, parseRosterText, type ParsedRow } from "@/lib/roster-import";
import { runAction } from "@/lib/run-action";
import { idSchema, teacher } from "../teacher-guard";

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
  return runAction("previewRosterAction", async () => {
    const user = await teacher();
    return previewRoster(user, idSchema.parse(classId), rowsOf(z.string().parse(text)));
  });
}

export async function importRosterAction(classId: string, text: string) {
  return runAction("importRosterAction", async () => {
    const user = await teacher();
    const counts = await applyRoster(user, idSchema.parse(classId), rowsOf(z.string().parse(text)));
    refresh(classId);
    return counts;
  });
}

export async function addStudentAction(classId: string, studentNo: string, name: string) {
  return runAction("addStudentAction", async () => {
    // The guard first: nothing the caller sent is looked at before we know they may use this at all.
    const user = await teacher();
    const row: ParsedRow = { line: 1, studentNo: z.string().parse(studentNo).trim(), name: z.string().parse(name).trim() };
    // Adding by hand never renames: a number that is already there is a mistake to point out.
    const counts = await applyRoster(user, idSchema.parse(classId), [row], { existingIsError: true });
    refresh(classId);
    return counts;
  });
}

export async function removeStudentAction(classId: string, studentId: string) {
  return runAction("removeStudentAction", async () => {
    const user = await teacher();
    await removeStudent(user, idSchema.parse(classId), idSchema.parse(studentId));
    refresh(classId);
  });
}

// The ids come from the browser. "all" means every student who has no account bound yet, and nothing else does.
export async function issueInvitesAction(classId: string, studentIds: string[] | "all") {
  return runAction("issueInvitesAction", async () => {
    const user = await teacher();
    const result = await issueInvites(user, idSchema.parse(classId), studentIds === "all" ? null : Array.isArray(studentIds) ? studentIds.map(String) : []);
    refresh(classId);
    return result;
  });
}

export async function resetBindingsAction(classId: string, studentIds: string[]) {
  return runAction("resetBindingsAction", async () => {
    const user = await teacher();
    const result = await resetBindings(user, idSchema.parse(classId), Array.isArray(studentIds) ? studentIds.map(String) : []);
    refresh(classId);
    return result;
  });
}
