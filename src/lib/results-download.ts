export type ResultsDownload =
  | { ok: true; blob: Blob; fileName: string }
  | { ok: false; reason: "signedOut" | "blocked" | "notFound" | "badAgent" | "away" | "failed" };

const XLSX_TYPE = "spreadsheetml.sheet";

function fileNameOf(disposition: string | null): string {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition ?? "")?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      // Fall through to the plain name.
    }
  }
  return "class-results.xlsx";
}

/**
 * Fetches the results file so that a refusal can be told to the teacher on the page: a plain link would take them to a
 * page of raw JSON. A 200 that is not a spreadsheet (a proxy's sign-in page) is a failure, not a file.
 */
export async function fetchResults(url: string, fetcher: typeof fetch = fetch): Promise<ResultsDownload> {
  let response: Response;
  try {
    response = await fetcher(url, { credentials: "same-origin", cache: "no-store" });
  } catch {
    return { ok: false, reason: "failed" };
  }
  if (response.status === 401) return { ok: false, reason: "signedOut" };
  if (response.status === 403) return { ok: false, reason: "blocked" };
  if (response.status === 404) return { ok: false, reason: "notFound" };
  if (response.status === 400) return { ok: false, reason: "badAgent" };
  if (response.status === 503) return { ok: false, reason: "away" };
  if (!response.ok || !(response.headers.get("content-type") ?? "").includes(XLSX_TYPE)) return { ok: false, reason: "failed" };
  try {
    return { ok: true, blob: await response.blob(), fileName: fileNameOf(response.headers.get("content-disposition")) };
  } catch {
    return { ok: false, reason: "failed" };
  }
}
