"use server";

import { redirect } from "next/navigation";
import { auth, devLoginEnabled, signIn, signOut } from "@/auth";
import { bindInvite } from "@/lib/class-join";
import { INVITE_CODE_PATTERN } from "@/lib/invite-code";

// The code ends up in a redirect address, so only a well-formed one is ever used there.
const joinPath = (code: string) => {
  if (!INVITE_CODE_PATTERN.test(code)) redirect("/login");
  return `/join/${code}`;
};

export async function signInToJoin(code: string, data?: FormData) {
  const path = joinPath(String(code));
  const dev = data?.get("email");
  if (devLoginEnabled && typeof dev === "string" && dev) await signIn("dev", { email: dev, redirectTo: path });
  // Ask which account, so "use another account" on a phone that holds one Google session does not return the same one.
  await signIn("google", { redirectTo: path }, { prompt: "select_account" });
}

export async function switchAccount(code: string) {
  await signOut({ redirectTo: joinPath(String(code)) });
}

/** Binds the signed-in account. What happened is read again by the page, so this only has to do it and go back. */
export async function bindAccount(code: string) {
  const path = joinPath(String(code));
  const email = (await auth())?.user?.email?.toLowerCase();
  if (!email) redirect(path);
  await bindInvite(email, String(code));
  redirect(path);
}
