import { cookies } from "next/headers";
import { getCurrentUser } from "@/lib/authz";
import { announcementStatus } from "@/lib/announcement-status";
import { dismissedCookie } from "@/lib/announcement-shared";
import { getLocale } from "@/lib/i18n-server";

/** The unread dot and the header banner for the signed-in person; the page asks again when the tab regains focus. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const dismissed = (await cookies()).get(dismissedCookie)?.value;
  const status = await announcementStatus(user.email, await getLocale(), dismissed);
  return Response.json(status, { headers: { "Cache-Control": "no-store" } });
}
