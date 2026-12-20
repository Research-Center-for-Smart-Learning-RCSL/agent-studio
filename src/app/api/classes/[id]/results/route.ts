import { canOpenClasses } from "@/lib/access";
import { getCurrentUser } from "@/lib/authz";
import { exportClassResults } from "@/lib/class-export";
import { isCrossSite } from "@/lib/cross-site";
import { getTranslator } from "@/lib/i18n-server";

type ResultsRoute = RouteContext<"/api/classes/[id]/results">;

const noStore = { "Cache-Control": "no-store" };
const allowedMethods = { ...noStore, Allow: "GET, OPTIONS" };
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function failure(error: string, status: number) {
  return Response.json({ error }, { status, headers: noStore });
}

// RFC 5987: the characters a filename* may leave unescaped; encodeURIComponent also leaves ' ( ) * alone.
const encodeFileName = (name: string) => encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// Next.js otherwise runs GET for HEAD, causing an audit entry without a download.
export function HEAD() {
  return new Response(null, { status: 405, headers: allowedMethods });
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: allowedMethods });
}

/** The class's results as an .xlsx file: on every agent, on the one `?agent=` names, or every agent side by side (`?view=matrix`). A person who does not teach the class gets the same 404 as for a class that does not exist. */
export async function GET(request: Request, context: ResultsRoute) {
  // Before anything is read or written: this route records the download and asks Logs, so another site must not start it.
  if (isCrossSite(request)) return failure("不允許從其他網站下載", 403);
  const user = await getCurrentUser();
  if (!user) return failure("請先登入", 401);
  if (!canOpenClasses(user)) return failure("找不到", 404);
  const { id } = await context.params;
  const search = new URL(request.url).searchParams;
  const matrix = search.get("view") === "matrix";
  const result = await exportClassResults(user, id, await getTranslator(), matrix ? { matrix } : { agentId: search.get("agent") || null });
  if (result.status === "notFound") return failure("找不到", 404);
  if (result.status === "badAgent") return failure("這個班級沒有這個 Agent", 400);
  if (result.status === "unavailable") return failure("目前讀不到 Logs，無法匯出", 503);
  return new Response(result.bytes as BodyInit, {
    headers: {
      ...noStore,
      "Content-Type": XLSX_TYPE,
      "Content-Disposition": `attachment; filename="class-results.xlsx"; filename*=UTF-8''${encodeFileName(result.fileName)}`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
