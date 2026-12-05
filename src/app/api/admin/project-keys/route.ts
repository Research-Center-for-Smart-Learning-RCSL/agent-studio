import { canOpenAdmin, getCurrentUser } from "@/lib/authz";
import { projectKeyOverview } from "@/lib/project-keys";

/**
 * Administrators and organization managers, each limited to the projects they manage. A route handler rather than a
 * server action, because the RCSL registry it consults can be slow and actions run one at a time on the client.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!canOpenAdmin(user)) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json(await projectKeyOverview(user), { headers: { "Cache-Control": "no-store" } });
}
