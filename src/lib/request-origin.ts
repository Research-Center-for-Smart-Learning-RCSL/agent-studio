/** The origin browsers send for this deployment: AUTH_URL when set, else the host the proxy forwarded. */
export function expectedOrigin(request: Request) {
  if (process.env.AUTH_URL) return new URL(process.env.AUTH_URL).origin;
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host"))?.split(",")[0].trim();
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0].trim() ?? new URL(request.url).protocol.replace(":", "");
  return host ? `${proto}://${host}` : new URL(request.url).origin;
}

/** A state-changing request must come from this site's own pages. */
export function fromOwnSite(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  return request.headers.get("origin") === expectedOrigin(request) && (!site || site === "same-origin");
}
