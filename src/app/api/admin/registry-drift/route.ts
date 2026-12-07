import { canOpenAdmin, getCurrentUser } from "@/lib/authz";
import { readRegistryDrift } from "@/lib/registry-drift-store";
import { logEvent, shortMessage } from "@/lib/request-log";

/** The registry keys Studio has never held and the devices are still served. Administrators only: it names every team. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!user.isAdmin || !canOpenAdmin(user)) return Response.json({ error: "forbidden" }, { status: 403 });
  try {
    return Response.json(await readRegistryDrift(user), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    logEvent("registry_drift_unavailable", { message: shortMessage(error) });
    return Response.json({ error: "registry unavailable" }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
