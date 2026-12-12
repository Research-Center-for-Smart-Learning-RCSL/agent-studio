import { z } from "zod";

export const AGENT_PROBLEMS = {
  badAgent: "請選擇要指派的 Agent",
  // One message for "no such agent", "not published" and "no access to its project", so the form cannot be used to probe agents.
  notAssignable: "找不到這個 Agent，或它還不能指派給班級",
  archived: "班級已封存，不能修改 Agent",
} as const;

/** Agent ids are `pmpt_...` or `agt_...`; the shape is not checked further, the lookup is what decides. */
export const agentIdSchema = z.string().trim().min(1, AGENT_PROBLEMS.badAgent).max(100, AGENT_PROBLEMS.badAgent);
