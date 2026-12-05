import { getCurrentUser } from "@/lib/authz";
import { registryDirectory } from "@/lib/rcsl";

/**
 * Administrators only. A route handler rather than a server action: actions run one at a time on the client,
 * so a slow registry would hold up every other action on the admin page.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (!user.isAdmin) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json(await registryDirectory(), { headers: { "Cache-Control": "no-store" } });
}
