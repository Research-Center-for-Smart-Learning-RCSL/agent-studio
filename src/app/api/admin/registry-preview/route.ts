import { canOpenAdmin, getCurrentUser } from "@/lib/authz";
import { previewOf } from "@/lib/registry-overlay";
import { logEvent, shortMessage } from "@/lib/request-log";
import { readRegistryOverlay } from "@/lib/runtime-registry";

/** What the devices would be served from Studio compared with what the registry serves them now. Administrators only: it names every team. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!user.isAdmin || !canOpenAdmin(user)) return Response.json({ error: "forbidden" }, { status: 403 });
  try {
    return Response.json(previewOf(await readRegistryOverlay()), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logEvent("registry_overlay_unavailable", { message: shortMessage(error) });
    return Response.json({ error: "registry unavailable" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
