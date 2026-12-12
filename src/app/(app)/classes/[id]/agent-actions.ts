"use server";

import { revalidatePath } from "next/cache";
import { assignAgent, unassignAgent } from "@/lib/class-agents";
import { runAction } from "@/lib/run-action";
import { idSchema, teacher } from "../teacher-guard";

const refresh = (classId: string) => {
  revalidatePath(`/classes/${classId}`);
  revalidatePath("/classes");
};

export async function assignAgentAction(classId: string, agentId: string) {
  return runAction("assignAgentAction", async () => {
    const user = await teacher();
    const result = await assignAgent(user, idSchema.parse(classId), String(agentId));
    refresh(classId);
    return result;
  });
}

export async function unassignAgentAction(classId: string, agentId: string) {
  return runAction("unassignAgentAction", async () => {
    const user = await teacher();
    const result = await unassignAgent(user, idSchema.parse(classId), String(agentId));
    refresh(classId);
    return result;
  });
}
