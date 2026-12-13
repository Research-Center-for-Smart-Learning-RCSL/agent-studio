import { NextResponse } from "next/server";
import { checkClassSession, recordRefusal, refusalsExhausted } from "@/lib/class-session";
import { clientIp } from "@/lib/login-ip";
import { readCapped } from "@/lib/read-capped";
import { loggedRoute } from "@/lib/request-log";
import { deviceAuthorized, runtimeError } from "@/lib/runtime-api";

const noStore = { "Cache-Control": "no-store" };
const maxBodyBytes = 2 * 1024;

/**
 * Whether a class code, and optionally a student number, are valid, and which agents they may use. Called by the
 * tablet in class mode with the credential it already sends to the registry. Every answer about the codes is a 200
 * with a status, so a tablet can tell "Studio said no" from "Studio could not be reached" (design.md, Runtime API).
 */
export const POST = loggedRoute("rcsl.class_session", async (request: Request) => {
  if (!deviceAuthorized(request)) return runtimeError(401, "unauthorized");
  const raw = await readCapped(request, maxBodyBytes);
  if (raw === null) return runtimeError(413, "body too large");
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return runtimeError(400, "body must be JSON");
  }
  const { classCode, studentNo } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof classCode !== "string") return runtimeError(400, "classCode must be a string");
  if (studentNo !== undefined && typeof studentNo !== "string") return runtimeError(400, "studentNo must be a string");

  const address = clientIp(request.headers);
  if (await refusalsExhausted(address, classCode)) {
    return NextResponse.json({ error: "too many refused attempts" }, { status: 429, headers: { ...noStore, "Retry-After": "60" } });
  }
  const answer = await checkClassSession(classCode, studentNo);
  if (answer.status !== "ok") await recordRefusal(address, classCode, answer.status);
  return NextResponse.json(answer, { headers: noStore });
});
