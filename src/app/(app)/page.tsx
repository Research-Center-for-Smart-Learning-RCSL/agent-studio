import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { agentPins, organizations, projects } from "@/db/schema";
import { listAgentsForProjects } from "@/lib/agents";
import { can, requireUser } from "@/lib/authz";
import { logsConfigured } from "@/lib/logs";
import { AgentList } from "./agent-list";

export default async function HomePage(props: PageProps<"/">) {
  const user = await requireUser();
  const { archived } = await props.searchParams;
  const includeArchived = archived === "1";
  const visible = user.isAdmin ? "all" : [...user.projectRoles.keys()];
  const hasAnyAccess = visible === "all" || visible.length > 0;
  const [rows, visibleProjects, pins] = await Promise.all([
    listAgentsForProjects(visible, includeArchived, "updated"),
    hasAnyAccess
      ? db
          .select({
            id: projects.id,
            name: projects.name,
            organizationId: organizations.id,
            organizationName: organizations.name,
            active: projects.active,
          })
          .from(projects)
          .innerJoin(organizations, eq(organizations.id, projects.organizationId))
          .where(visible === "all" ? undefined : inArray(projects.id, visible))
          .orderBy(asc(organizations.name), asc(organizations.id), asc(projects.name), asc(projects.id))
      : [],
    hasAnyAccess ? db.select({ id: agentPins.agentId }).from(agentPins).where(eq(agentPins.userEmail, user.email)) : [],
  ]);
  const editableProjects = visibleProjects.filter((p) => p.active && can(user, p.id, "editor"));
  const pinnedIds = new Set(pins.map(({ id }) => id));

  return (
    <AgentList
      key={user.email}
      rows={rows.map((row) => ({
        ...row,
        updatedAt: row.updatedAt.toISOString(),
        archivedAt: row.archivedAt?.toISOString() ?? null,
        pinned: pinnedIds.has(row.id),
      }))}
      projects={visibleProjects}
      editableProjects={editableProjects}
      includeArchived={includeArchived}
      hasAnyAccess={hasAnyAccess}
      userEmail={user.email}
      logsEnabled={logsConfigured()}
    />
  );
}
