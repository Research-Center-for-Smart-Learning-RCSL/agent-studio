import { isIP } from "node:net";
import type { Geo } from "./login-place";

export const loginRetentionDays = 90;

/**
 * The address the reverse proxy saw. Nginx Proxy Manager overwrites X-Real-IP with the peer address, so through it a
 * client cannot choose it; X-Forwarded-For is only a fallback, and only its last entry (the one the proxy appended)
 * counts. The app port is also reachable on the LAN, where a caller can set these headers, so the address is
 * trustworthy only for sign-ins that came through the proxy.
 */
export function clientIp(headers: { get(name: string): string | null }): string | null {
  const candidates = [headers.get("x-real-ip"), headers.get("x-forwarded-for")?.split(",").pop()];
  for (const raw of candidates) {
    const value = raw?.trim().replace(/^::ffff:/i, "");
    if (value && isIP(value)) return value;
  }
  return null;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : null);

/** The fields of an ipwho.is answer, or null when the service said it could not place the address. */
export function parseGeo(body: unknown): Geo | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (b.success !== true) return null;
  const connection = b.connection && typeof b.connection === "object" ? (b.connection as Record<string, unknown>) : {};
  const geo = { countryCode: text(b.country_code), country: text(b.country), region: text(b.region), city: text(b.city), isp: text(connection.isp) };
  return geo.country || geo.city ? geo : null;
}
