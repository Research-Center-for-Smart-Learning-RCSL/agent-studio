import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db/client";
import { toolSkills } from "./tool-skills";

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
