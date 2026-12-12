"use server";

import { revalidatePath } from "next/cache";
import { resetClassCode, setClassArchived, updateClassSettings } from "@/lib/class-admin";
import { classSettingsSchema } from "@/lib/class-settings-input";
import { addTeacher, removeTeacher } from "@/lib/class-teachers";
import { runAction } from "@/lib/run-action";
import { idSchema, teacher } from "../teacher-guard";

const refresh = (classId: string) => {
  revalidatePath(`/classes/${classId}`);
  revalidatePath("/classes");
};

export async function saveSettingsAction(classId: string, input: unknown) {
  return runAction("saveSettingsAction", async () => {
    const user = await teacher();
    const parsed = classSettingsSchema.safeParse(input);
    // A message alone, already in the teacher's terms; a field path in front would only be noise.
    if (!parsed.success) throw new Error(parsed.error.issues[0].message);
    const result = await updateClassSettings(user, idSchema.parse(classId), parsed.data);
    refresh(classId);
    return result;
  });
}

export async function resetClassCodeAction(classId: string) {
  return runAction("resetClassCodeAction", async () => {
    const user = await teacher();
    const result = await resetClassCode(user, idSchema.parse(classId));
    refresh(classId);
    return result;
  });
}

export async function archiveClassAction(classId: string, archived: boolean) {
  return runAction("archiveClassAction", async () => {
    const user = await teacher();
    const result = await setClassArchived(user, idSchema.parse(classId), archived === true);
    refresh(classId);
    return result;
  });
}

export async function addTeacherAction(classId: string, email: string) {
  return runAction("addTeacherAction", async () => {
    const user = await teacher();
    const result = await addTeacher(user, idSchema.parse(classId), String(email));
    refresh(classId);
    return result;
  });
}

export async function removeTeacherAction(classId: string, email: string) {
  return runAction("removeTeacherAction", async () => {
    const user = await teacher();
    const result = await removeTeacher(user, idSchema.parse(classId), String(email));
    refresh(classId);
    return result;
  });
}
