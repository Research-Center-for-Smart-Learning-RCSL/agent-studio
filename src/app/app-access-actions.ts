"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@/auth";
import { setAppAccess } from "@/lib/app-access";
import { ForbiddenError } from "@/lib/forbidden";
import { runAction } from "@/lib/run-action";

/**
 * Server actions are public endpoints: the person comes from the session, never from the request, and the library
 * decides whether they have a choice at all.
 */
export async function setAppAccessAction(mode: unknown) {
  return runAction("setAppAccessAction", async () => {
    const email = (await auth())?.user?.email?.toLowerCase();
    if (!email) throw new ForbiddenError();
    const result = await setAppAccess(email, mode);
    revalidatePath("/", "layout");
    return result;
  });
}
