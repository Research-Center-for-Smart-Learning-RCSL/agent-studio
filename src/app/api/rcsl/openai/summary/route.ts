import { NextResponse } from "next/server";
import { loggedRoute } from "@/lib/request-log";
import { readDirectory } from "@/lib/runtime-directory";
import { deviceAuthorized } from "@/lib/runtime-api";

/**
 * The registry's `GET /openai/summary` for the Tablet: the OpenAI identifiers of Studio's organizations and projects,
 * which are the ones the registry's own summary listed plus whatever Studio has taken in since. Same body as the
 * runtime directory, authorized with the credential the devices already send to the registry.
 */
export const GET = loggedRoute("rcsl.openai.summary", async (request: Request) => {
  if (!deviceAuthorized(request)) return NextResponse.json({ status: false, msg: "unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(
    { status: true, msg: "Successfully parsed OpenAI organizations and projects", data: await readDirectory() },
    { headers: { "Cache-Control": "no-store" } },
  );
});
