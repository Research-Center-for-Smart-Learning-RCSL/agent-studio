import { listProjectSkills } from "@/lib/openai-skills";
import { skillsOnlyUsedBy } from "@/lib/skill-cleanup";
import { failure, providerFailure, skillAccess } from "@/lib/skill-route";
import { skillReferences } from "@/lib/skill-usage";

type ExclusiveRoute = RouteContext<"/api/agents/[id]/skills/exclusive">;

/** Skills that only this agent attaches, offered for deletion when it is archived. */
export async function GET(request: Request, context: ExclusiveRoute) {
  const access = await skillAccess(request, context, false);
  if (access instanceof Response) return access;
  const noStore = { "Cache-Control": "no-store" };
  const mine = skillsOnlyUsedBy(await skillReferences(access.projectId), access.agentId);
  if (mine.length === 0) return Response.json({ skills: [] }, { headers: noStore });
  try {
    const skills = (await listProjectSkills(access)).filter((skill) => mine.includes(skill.id));
    return Response.json({ skills: skills.map(({ id, name }) => ({ id, name })) }, { headers: noStore });
  } catch (error) {
    const response = providerFailure(error, access.projectId, "listing");
    return response.status === 502 ? failure("暫時無法讀取專案的 skills", 502) : response;
  }
}
