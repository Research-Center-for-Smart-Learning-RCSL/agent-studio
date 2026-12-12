import { NextResponse } from "next/server";
import { agentsForAccount } from "@/lib/account-agents";
import { accountSchema } from "@/lib/account-schema";
import { loggedRoute } from "@/lib/request-log";
import { runtimeAuthorized, runtimeError } from "@/lib/runtime-api";

/**
 * The agents the chat backend may let one account use. A POST with the account in the body, because an address ends
 * up in access logs and this one would hold an email. Never logged, never cached by a client.
 */
export const POST = loggedRoute("runtime.account_agents", async (request: Request) => {
  if (!runtimeAuthorized(request)) return runtimeError(401, "unauthorized");
  const body = await request.json().catch(() => null);
  const account = accountSchema.safeParse(body);
  if (!account.success) return runtimeError(400, "email or sub is required");
  return NextResponse.json(await agentsForAccount(account.data), { headers: { "Cache-Control": "no-store" } });
});
