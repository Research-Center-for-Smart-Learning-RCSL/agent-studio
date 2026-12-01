/** An agent that attaches a skill in its published or newest version. Archived agents count: they can be restored. */
export type SkillReference = { agentId: string; name: string; archived: boolean };

export type SkillReferences = Map<string, SkillReference[]>;

/** "unused": no agent attaches it. "exclusive": no agent other than the given one attaches it. */
export type CleanupGuard = "unused" | "exclusive";

export const cleanupGuards: readonly string[] = ["unused", "exclusive"];

export function referencedOutside(references: SkillReferences, skillId: string, agentId?: string) {
  return (references.get(skillId) ?? []).filter((reference) => reference.agentId !== agentId);
}

/** Skills the agent attaches and nobody else does. */
export function skillsOnlyUsedBy(references: SkillReferences, agentId: string): string[] {
  return [...references]
    .filter(([, users]) => users.some((user) => user.agentId === agentId) && users.every((user) => user.agentId === agentId))
    .map(([skillId]) => skillId);
}

export function guardAllows(guard: CleanupGuard, references: SkillReferences, skillId: string, agentId: string) {
  return referencedOutside(references, skillId, guard === "exclusive" ? agentId : undefined).length === 0;
}
