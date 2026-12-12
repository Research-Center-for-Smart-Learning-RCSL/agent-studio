"use server";

import { revalidatePath } from "next/cache";
import { assignAgent, unassignAgent } from "@/lib/class-agents";
import { assignStudentAgents, unassignStudentAgents } from "@/lib/class-student-agents";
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

// The ids come from the browser: an array of anything is accepted here and checked by the schema in the library.
export async function assignStudentAgentsAction(classId: string, studentIds: string[], agentId: string) {
  return runAction("assignStudentAgentsAction", async () => {
    const user = await teacher();
    const result = await assignStudentAgents(user, idSchema.parse(classId), Array.isArray(studentIds) ? studentIds.map(String) : [], String(agentId));
    refresh(classId);
    return result;
  });
}

export async function unassignStudentAgentsAction(classId: string, studentIds: string[], agentId: string) {
  return runAction("unassignStudentAgentsAction", async () => {
    const user = await teacher();
    const result = await unassignStudentAgents(user, idSchema.parse(classId), Array.isArray(studentIds) ? studentIds.map(String) : [], String(agentId));
    refresh(classId);
    return result;
  });
}
