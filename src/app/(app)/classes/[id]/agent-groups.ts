/** An agent as the pickers show it. */
export type AgentRow = { id: string; name: string; projectName: string; organizationName: string; projectId: string; organizationId: string };

type Named = { id: string; name: string };

export type PickerView = {
  organizations: Named[];
  /** The organization shown as chosen: the one picked if it still has agents, else the only one there is. */
  organizationId: string | undefined;
  projects: Named[];
  projectId: string | undefined;
  agents: Named[];
};

/**
 * What the three pickers (organization, then project, then agent) offer for the choices made so far. A level with a
 * single option is chosen for the person, and a choice that no longer has agents under it (the last one was just
 * assigned) falls back the same way, so the view never shows something that cannot be picked. The order is the one
 * the server already gives.
 */
export function pickerView(agents: readonly AgentRow[], organizationId?: string, projectId?: string): PickerView {
  const unique = (rows: readonly AgentRow[], id: (row: AgentRow) => string, name: (row: AgentRow) => string): Named[] => {
    const seen = new Map<string, Named>();
    for (const row of rows) if (!seen.has(id(row))) seen.set(id(row), { id: id(row), name: name(row) });
    return [...seen.values()];
  };
  const organizations = unique(agents, (a) => a.organizationId, (a) => a.organizationName);
  const org = organizations.find((o) => o.id === organizationId)?.id ?? (organizations.length === 1 ? organizations[0].id : undefined);
  const projects = org ? unique(agents.filter((a) => a.organizationId === org), (a) => a.projectId, (a) => a.projectName) : [];
  const project = projects.find((p) => p.id === projectId)?.id ?? (projects.length === 1 ? projects[0].id : undefined);
  const choices = project ? agents.filter((a) => a.projectId === project).map((a) => ({ id: a.id, name: a.name })) : [];
  return { organizations, organizationId: org, projects, projectId: project, agents: choices };
}
