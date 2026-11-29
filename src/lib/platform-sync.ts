import "server-only";
import { eq, max } from "drizzle-orm";
import { db } from "@/db/client";
import { agentVersions } from "@/db/schema";

/** When an agent version was last copied from the OpenAI platform; null when none ever was. */
export async function lastPlatformSync(): Promise<Date | null> {
  const [row] = await db.select({ at: max(agentVersions.createdAt) }).from(agentVersions).where(eq(agentVersions.source, "openai-import"));
  return row?.at ?? null;
}
