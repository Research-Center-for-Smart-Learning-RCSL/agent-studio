// The list agent.rcsl.online and the tablet app read to turn an organization and project name into a project id.
// Field names are those of the RCSL `/openai/summary` endpoint, so a reader needs no change to use Studio instead.

export type DirectoryRow = {
  organization_title: string;
  organization_id: string;
  projects: { project_title: string; project_id: string }[];
};

/**
 * Keeps the order given. A project whose organization is not in the list is left out rather than invented, and so is an
 * organization without projects: readers use this list to offer organizations and projects to pick from.
 */
export function directoryRows(
  organizations: { id: string; name: string }[],
  projects: { id: string; name: string; organizationId: string }[],
): DirectoryRow[] {
  return organizations
    .map((organization) => ({
      organization_title: organization.name,
      organization_id: organization.id,
      projects: projects.filter((project) => project.organizationId === organization.id).map((project) => ({ project_title: project.name, project_id: project.id })),
    }))
    .filter((row) => row.projects.length > 0);
}
