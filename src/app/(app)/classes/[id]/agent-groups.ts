/** An agent as the pickers show it. */
export type AgentRow = { id: string; name: string; projectName: string; organizationName: string };

/**
 * Select options grouped by organization and project, in the order the server already gives, so the groups come out
 * contiguous.
 */
export function groupAgents(agents: AgentRow[]): { label: string; options: { value: string; label: string }[] }[] {
  const groups = new Map<string, { label: string; options: { value: string; label: string }[] }>();
  for (const agent of agents) {
    const key = `${agent.organizationName} / ${agent.projectName}`;
    if (!groups.has(key)) groups.set(key, { label: key, options: [] });
    groups.get(key)!.options.push({ value: agent.id, label: agent.name });
  }
  return [...groups.values()];
}
