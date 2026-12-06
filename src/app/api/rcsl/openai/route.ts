import { NextResponse } from "next/server";
import { registryBody } from "@/lib/registry-overlay";
import { loggedRoute, logEvent, shortMessage } from "@/lib/request-log";
import { readRegistryOverlay } from "@/lib/runtime-registry";
import { deviceAuthorized, runtimeError } from "@/lib/runtime-api";

/**
 * The registry's `GET /openai` as the Tablet and the Robot read it, answered from Studio's keys laid over the
 * registry (docs/api-key-management.md, Phase 2). Authorized with the credential those apps already send to the
 * registry. Nothing calls it until a proxy sends `/openai` here.
 */
export const GET = loggedRoute("rcsl.openai", async (request: Request) => {
  if (!deviceAuthorized(request)) return NextResponse.json({ status: false, msg: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const { served } = await readRegistryOverlay();
    return NextResponse.json({ status: true, msg: "", data: registryBody(served) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logEvent("registry_overlay_unavailable", { message: shortMessage(error) });
    return runtimeError(502, "registry unavailable");
  }
});
