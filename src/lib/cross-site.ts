/**
 * True when a browser says another site started this request. A cookie rides on a cross-site top-level navigation, so
 * a GET route that writes an audit row or calls another service must not take one. `same-site` is refused too: a
 * sibling subdomain is not this app. Browsers without Sec-Fetch-Site fall back to Origin and Referer when they send
 * them; a request that carries none of the three (a script, an old browser opened from the address bar) is let through.
 */
export function isCrossSite(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null) return fetchSite !== "same-origin" && fetchSite !== "none";
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? new URL(request.url).host).split(",")[0].trim();
  for (const name of ["origin", "referer"]) {
    const value = request.headers.get(name);
    if (!value) continue;
    try {
      if (new URL(value).host !== host) return true;
    } catch {
      return true;
    }
  }
  return false;
}
