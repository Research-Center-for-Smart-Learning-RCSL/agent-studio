import { NextResponse } from "next/server";
import { checkClassSession, classSessionSchema } from "@/lib/class-session";
import { loggedRoute } from "@/lib/request-log";
import { runtimeAuthorized, runtimeError } from "@/lib/runtime-api";

/**
 * Whether a class code and a student number are valid, for the chat backend to answer a tablet in class mode. A POST
 * so the codes stay out of access logs. A wrong code or number is a 200 with a status, so the backend can tell "Studio
 * said no" from "Studio could not be reached".
 */
export const POST = loggedRoute("runtime.class_session", async (request: Request) => {
  if (!runtimeAuthorized(request)) return runtimeError(401, "unauthorized");
  const body = classSessionSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return runtimeError(400, "classCode is required and studentNo must be a string");
  return NextResponse.json(await checkClassSession(body.data), { headers: { "Cache-Control": "no-store" } });
});
