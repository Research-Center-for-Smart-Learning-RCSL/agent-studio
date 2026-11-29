import { cookies } from "next/headers";
import { getCurrentUser } from "@/lib/authz";
import { readAnnouncementStatus } from "@/lib/announcement-status";
import { logEvent, shortMessage } from "@/lib/request-log";
import { dismissedCookie } from "@/lib/announcement-shared";
import { getLocale } from "@/lib/i18n-server";

/** The unread dot and the header banner for the signed-in person; the page asks again when the tab regains focus. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  const dismissed = (await cookies()).get(dismissedCookie)?.value;
  try {
    const status = await readAnnouncementStatus(user.email, await getLocale(), dismissed);
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    // An error, not an empty answer: the page keeps what it shows instead of hiding a banner for one bad moment.
    logEvent("announcement_status_failed", { message: shortMessage(error) });
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
