import { NextResponse } from "next/server";
import { loggedRoute } from "@/lib/request-log";
import { readDirectory } from "@/lib/runtime-directory";
import { runtimeAuthorized, runtimeError } from "@/lib/runtime-api";

/**
 * Organizations and projects by name and OpenAI id. The body has the shape of RCSL's `/openai/summary`
 * (`status`, `msg`, `data`), so a service that reads that list can read this one unchanged.
 */
export const GET = loggedRoute("runtime.directory", async (request: Request) => {
  if (!runtimeAuthorized(request)) return runtimeError(401, "unauthorized");
  return NextResponse.json(
    { status: true, msg: "Organizations and projects of RCSL Agent Studio", data: await readDirectory() },
    { headers: { "Cache-Control": "no-store" } },
  );
});
