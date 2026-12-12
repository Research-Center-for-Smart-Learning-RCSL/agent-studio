"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { canOpenClasses } from "@/lib/access";
import { ForbiddenError, requireUser } from "@/lib/authz";
import { createClass } from "@/lib/classes";
import { runAction } from "@/lib/run-action";

const nameSchema = z
  .string()
  .trim()
  .min(1, "請輸入班級名稱")
  .max(80, "班級名稱最多 80 個字")
  // A NUL cannot be stored by the database, and no other control character belongs in a name.
  .refine((value) => !/\p{Cc}/u.test(value), "班級名稱含有不能使用的字元");

export async function createClassAction(name: string) {
  return runAction("createClassAction", async () => {
    const user = await requireUser();
    if (!canOpenClasses(user)) throw new ForbiddenError();
    const parsed = nameSchema.safeParse(name);
    // A message alone: the name is the only field, so a field path in front would only be noise.
    if (!parsed.success) throw new Error(parsed.error.issues[0].message);
    const created = await createClass(user, parsed.data);
    revalidatePath("/classes");
    return created;
  });
}
