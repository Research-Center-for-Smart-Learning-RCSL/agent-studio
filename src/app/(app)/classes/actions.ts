"use server";

import { revalidatePath } from "next/cache";
import { classNameSchema } from "@/lib/class-settings-input";
import { createClass } from "@/lib/classes";
import { runAction } from "@/lib/run-action";
import { teacher } from "./teacher-guard";

export async function createClassAction(name: string) {
  return runAction("createClassAction", async () => {
    const user = await teacher();
    const parsed = classNameSchema.safeParse(name);
    // A message alone: the name is the only field, so a field path in front would only be noise.
    if (!parsed.success) throw new Error(parsed.error.issues[0].message);
    const created = await createClass(user, parsed.data);
    revalidatePath("/classes");
    return created;
  });
}
