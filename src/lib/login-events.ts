import "server-only";
import { and, desc, eq, gt, isNotNull, lt, sql } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db/client";
import { loginEvents } from "@/db/schema";
import { clientIp, loginRetentionDays, parseGeo } from "./login-ip";
import { isPublicIp, type Geo } from "./login-place";

const lookupUrl = (ip: string) => `https://ipwho.is/${encodeURIComponent(ip)}?fields=success,country,country_code,region,city,connection`;

/** The same address resolves to the same place for a month, so a person signing in daily costs one lookup. */
const reuseDays = 30;

async function lookup(ip: string): Promise<(Geo & { at?: Date }) | null> {
  const known = await db
    .select()
    .from(loginEvents)
    .where(and(eq(loginEvents.ip, ip), isNotNull(loginEvents.geoAt), gt(loginEvents.geoAt, sql`now() - make_interval(days => ${reuseDays})`)))
    .orderBy(desc(loginEvents.id))
    .limit(1);
  if (known[0]) {
    const { countryCode, country, region, city, isp, geoAt } = known[0];
    // Keeping the original lookup time lets an address that signs in every day still be looked up again after the reuse window.
    return { countryCode, country, region, city, isp, at: geoAt ?? undefined };
  }
  const response = await fetch(lookupUrl(ip), { signal: AbortSignal.timeout(5000), cache: "no-store" });
  return response.ok ? parseGeo(await response.json()) : null;
}

/**
 * Notes a sign-in with the address it came from, and places the address in the background. Signing in must never
 * wait for, or fail because of, the third-party lookup or this table, so every failure here is swallowed.
 */
export async function recordLogin(email: string): Promise<void> {
  try {
    const ip = clientIp(await headers());
    const [row] = await db.insert(loginEvents).values({ userEmail: email, ip }).returning({ id: loginEvents.id });
    await db.delete(loginEvents).where(lt(loginEvents.createdAt, sql`now() - make_interval(days => ${loginRetentionDays})`));
    if (ip && isPublicIp(ip)) {
      void lookup(ip)
        .then((found) => {
          if (!found) return;
          const { at, ...geo } = found;
          return db.update(loginEvents).set({ ...geo, geoAt: at ?? new Date() }).where(eq(loginEvents.id, row.id));
        })
        .catch(() => {});
    }
  } catch {
    // See above: a missing login record is better than a refused sign-in.
  }
}
