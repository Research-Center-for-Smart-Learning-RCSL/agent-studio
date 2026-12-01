import { listProjectSkills, createSkill } from "@/lib/openai-skills";
import { failure, providerFailure, readSkillUpload, skillAccess } from "@/lib/skill-route";
import { skillReferences } from "@/lib/skill-usage";
import { recordSkillEvent, skillUploadAction, uploadLimited } from "@/lib/tool-file-usage";

type SkillsRoute = RouteContext<"/api/agents/[id]/skills">;

const noStore = { "Cache-Control": "no-store" };

/** Lists the skills the agent's OpenAI project owns, for the Hosted Shell settings. Editors only. */
export async function GET(request: Request, context: SkillsRoute) {
  const access = await skillAccess(request, context, false);
  if (access instanceof Response) return access;
  try {
    const [skills, references] = await Promise.all([listProjectSkills(access), skillReferences(access.projectId)]);
    return Response.json({ skills: skills.map((skill) => ({ ...skill, unused: !references.has(skill.id) })) }, { headers: noStore });
  } catch (error) {
    const response = providerFailure(error, access.projectId, "listing");
    return response.status === 502 ? failure("暫時無法讀取專案的 skills，仍可手動輸入 skill ID", 502) : response;
  }
}

/** Uploads a zip as a new skill in the project. */
export async function POST(request: Request, context: SkillsRoute) {
  const access = await skillAccess(request, context, true);
  if (access instanceof Response) return access;
  if (await uploadLimited(access.user.email, access.projectId, skillUploadAction)) return failure("上傳過於頻繁，請稍後再試", 429);
  const upload = await readSkillUpload(request);
  if (upload instanceof Response) return upload;
  try {
    const { skill, ready } = await createSkill(access, upload.bytes, upload.filename);
    // The skill already exists in OpenAI, so a failed audit write must not turn it into an error.
    await recordSkillEvent(access.user.email, access.agentId, skillUploadAction, {
      projectId: access.projectId, skillId: skill.id, name: skill.name, version: skill.defaultVersion, files: upload.summary.files,
    }).catch((error: unknown) => console.error("skills audit write failed", error instanceof Error ? error.name : typeof error));
    return Response.json({ skill, ready }, { status: 201, headers: noStore });
  } catch (error) {
    return providerFailure(error, access.projectId, "create");
  }
}
