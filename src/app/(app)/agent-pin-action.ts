"use server";

import { and, eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { z } from "zod";
import { db } from "@/db/client";
import { agentPins } from "@/db/schema";
import { getAgent } from "@/lib/agents";
import { can, ForbiddenError, requireUser } from "@/lib/authz";
import { runAction } from "@/lib/run-action";

export async function setAgentPinnedAction(agentId: string, pinned: boolean) {
  return runAction("setAgentPinnedAction", async () => {
    const user = await requireUser();
    const id = z.string().min(1).parse(agentId);
    const shouldPin = z.boolean().parse(pinned);
    const found = await getAgent(id);
    if (!found || !can(user, found.agent.projectId, "viewer")) throw new ForbiddenError();

    if (shouldPin) {
      await db.insert(agentPins).values({ userEmail: user.email, agentId: id }).onConflictDoNothing();
    } else {
      await db.delete(agentPins).where(and(eq(agentPins.userEmail, user.email), eq(agentPins.agentId, id)));
    }
    refresh();
  });
}
