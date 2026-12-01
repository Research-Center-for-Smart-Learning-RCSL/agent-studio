import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { toolSkills } from "./tool-skills";
import type { SkillReferences } from "./skill-cleanup";

export type SkillUser = { agentId: string; name: string; pins: (string | null)[] };

/**
 * Agents of the project whose published or latest version attaches the skill, with the version each one pins
 * (null follows the default). Older versions are history and do not count.
 */
export async function skillUsers(projectId: string, skillId: string): Promise<SkillUser[]> {
  const { rows } = await db.execute<{ id: string; name: string; tools: unknown }>(sql`
    select a.id, a.name, v.tools
    from agents a join agent_versions v on v.agent_id = a.id
    where a.project_id = ${projectId} and a.archived_at is null
      and (v.version = a.published_version or v.version = (select max(m.version) from agent_versions m where m.agent_id = a.id))
      and v.tools::text like ${`%"skill_id": "${skillId}"%`}
    order by a.name`);
  const users = new Map<string, SkillUser>();
  for (const row of rows) {
    for (const tool of Array.isArray(row.tools) ? row.tools : []) {
      const skills = tool && typeof tool === "object" ? toolSkills(tool as Record<string, unknown>) : null;
      if (!skills?.ids.includes(skillId)) continue;
      const user = users.get(row.id) ?? { agentId: row.id, name: row.name, pins: [] };
      const pin = skills.versions[skillId] ?? null;
      if (!user.pins.includes(pin)) user.pins.push(pin);
      users.set(row.id, user);
    }
  }
  return [...users.values()];
}

/**
 * Every agent of the project, archived ones included, whose published or newest version attaches a skill,
 * keyed by skill. Cleanup decisions use it because an archived agent can be restored.
 */
export async function skillReferences(projectId: string): Promise<SkillReferences> {
  const { rows } = await db.execute<{ id: string; name: string; archived: boolean; tools: unknown }>(sql`
    select a.id, a.name, a.archived_at is not null as archived, v.tools
    from agents a join agent_versions v on v.agent_id = a.id
    where a.project_id = ${projectId}
      and (v.version = a.published_version or v.version = (select max(m.version) from agent_versions m where m.agent_id = a.id))
      and v.tools::text like '%"skill_id":%'`);
  const references: SkillReferences = new Map();
  for (const row of rows) {
    for (const tool of Array.isArray(row.tools) ? row.tools : []) {
      const skills = tool && typeof tool === "object" ? toolSkills(tool as Record<string, unknown>) : null;
      for (const id of skills?.ids ?? []) {
        const users = references.get(id) ?? [];
        if (!users.some((user) => user.agentId === row.id)) users.push({ agentId: row.id, name: row.name, archived: row.archived });
        references.set(id, users);
      }
    }
  }
  return references;
}
