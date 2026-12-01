/** How many of a person's latest sign-ins the admin page lists. */
export const loginsPerPerson = 20;

export type Geo = { countryCode: string | null; country: string | null; region: string | null; city: string | null; isp: string | null };

/**
 * False for loopback, private, link-local and shared-address ranges, which no geolocation service can place.
 * Expects an address already validated by clientIp; this file is also bundled for the browser, so it cannot use node:net.
 */
export function isPublicIp(ip: string): boolean {
  const v = ip.replace(/^::ffff:/i, "");
  if (!v.includes(":")) {
    const [a, b] = v.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
  }
  const s = v.toLowerCase();
  return !(s === "::" || s === "::1" || /^fe[89ab]/.test(s) || /^f[cd]/.test(s) || s.startsWith("ff") || /^2001:0?db8:/.test(s));
}

/** "City, Region, Country", leaving out parts that are missing or repeat the part before them. */
export function formatPlace(geo: Pick<Geo, "country" | "region" | "city">): string {
  const parts: string[] = [];
  for (const part of [geo.city, geo.region, geo.country]) if (part && !parts.includes(part)) parts.push(part);
  return parts.join(", ");
}
