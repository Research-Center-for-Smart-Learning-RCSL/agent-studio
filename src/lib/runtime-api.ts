import "server-only";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { env } from "./env";

export function runtimeAuthorized(request: Request): boolean {
  const header = request.headers.get("authorization") ?? "";
  const given = Buffer.from(header.replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(env.runtimeToken);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * The Authorization value the Tablet and the Robot send to the RCSL data API, which Studio holds as
 * RCSL_AUTHORIZATION. A device presents it exactly as the registry expects it. An unset setting throws, so a missing
 * credential never authorizes an empty header.
 */
export function deviceAuthorized(request: Request): boolean {
  const expected = Buffer.from(env.rcslAuthorization);
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function runtimeError(status: number, message: string) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}
