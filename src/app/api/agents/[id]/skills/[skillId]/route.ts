import { deleteSkill, getSkill, listSkillVersions, setDefaultVersion, skillVersionPattern } from "@/lib/openai-skills";
import { failure, providerFailure, skillAccess } from "@/lib/skill-route";
import { cleanupGuards, guardAllows, type CleanupGuard } from "@/lib/skill-cleanup";
import { skillReferences, skillUsers } from "@/lib/skill-usage";
import { recordSkillEvent } from "@/lib/tool-file-usage";
import { toolSkillId } from "@/lib/tool-skills";

type SkillRoute = RouteContext<"/api/agents/[id]/skills/[skillId]">;

const noStore = { "Cache-Control": "no-store" };
const audit = (error: unknown) => console.error("skills audit write failed", error instanceof Error ? error.name : typeof error);

/** One skill with its versions and the agents that attach it. */
export async function GET(request: Request, context: SkillRoute) {
  const access = await skillAccess(request, context, false);
  if (access instanceof Response) return access;
  const { skillId } = await context.params;
  if (!toolSkillId.test(skillId)) return failure("skill ID 無效", 400);
  try {
    const [skill, versions, users] = await Promise.all([
      getSkill(access, skillId),
      listSkillVersions(access, skillId),
      skillUsers(access.projectId, skillId),
    ]);
    return Response.json({ skill, versions, users }, { headers: noStore });
  } catch (error) {
    return providerFailure(error, access.projectId, "read");
  }
}

/** Makes one version the skill's default. */
export async function PATCH(request: Request, context: SkillRoute) {
  const access = await skillAccess(request, context, true);
  if (access instanceof Response) return access;
  const { skillId } = await context.params;
  if (!toolSkillId.test(skillId)) return failure("skill ID 無效", 400);
  const body = await request.json().catch(() => null) as { defaultVersion?: unknown } | null;
  const version = typeof body?.defaultVersion === "string" ? body.defaultVersion : "";
  if (!skillVersionPattern.test(version)) return failure("版本號無效", 400);
  try {
    await getSkill(access, skillId);
    const skill = await setDefaultVersion(access, skillId, version);
    await recordSkillEvent(access.user.email, access.agentId, "skills.default", {
      projectId: access.projectId, skillId, name: skill.name, version,
    }).catch(audit);
    return Response.json({ skill }, { headers: noStore });
  } catch (error) {
    return providerFailure(error, access.projectId, "default");
  }
}

/** Deletes the skill and every version of it. */
export async function DELETE(request: Request, context: SkillRoute) {
  const guard = new URL(request.url).searchParams.get("guard");
  // Archiving an agent comes first, and only then are the skills it alone attached deleted.
  const access = await skillAccess(request, context, true, guard === "exclusive");
  if (access instanceof Response) return access;
  const { skillId } = await context.params;
  if (!toolSkillId.test(skillId)) return failure("skill ID 無效", 400);
  if (guard !== null && !cleanupGuards.includes(guard)) return failure("清理條件無效", 400);
  try {
    // The read proves the skill belongs to this project before anything is deleted, so its errors must stop the request.
    const { name } = await getSkill(access, skillId);
    // Cleanup flows pass a guard so a skill that was attached in the meantime is not removed from under an agent.
    if (guard && !guardAllows(guard as CleanupGuard, await skillReferences(access.projectId), skillId, access.agentId)) {
      return failure("還有其他 Agent 正在使用這個 skill，未刪除", 409);
    }
    await deleteSkill(access, skillId);
    await recordSkillEvent(access.user.email, access.agentId, "skills.delete", { projectId: access.projectId, skillId, name, ...(guard && { guard }) }).catch(audit);
    return Response.json({ deleted: true }, { headers: noStore });
  } catch (error) {
    return providerFailure(error, access.projectId, "delete");
  }
}
