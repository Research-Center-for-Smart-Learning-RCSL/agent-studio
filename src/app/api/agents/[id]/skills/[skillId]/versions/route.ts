import { createSkillVersion } from "@/lib/openai-skills";
import { failure, providerFailure, readSkillUpload, skillAccess } from "@/lib/skill-route";
import { recordSkillEvent, skillUploadAction, uploadLimited } from "@/lib/tool-file-usage";
import { toolSkillId } from "@/lib/tool-skills";

type VersionsRoute = RouteContext<"/api/agents/[id]/skills/[skillId]/versions">;

/** Uploads a zip as a new version of an existing skill, optionally making it the default. */
export async function POST(request: Request, context: VersionsRoute) {
  const access = await skillAccess(request, context, true);
  if (access instanceof Response) return access;
  const { skillId } = await context.params;
  if (!toolSkillId.test(skillId)) return failure("skill ID 無效", 400);
  if (await uploadLimited(access.user.email, access.projectId, skillUploadAction)) return failure("上傳過於頻繁，請稍後再試", 429);
  const upload = await readSkillUpload(request);
  if (upload instanceof Response) return upload;
  const makeDefault = upload.form.get("makeDefault") === "true";
  try {
    const result = await createSkillVersion(access, skillId, upload.bytes, upload.filename, makeDefault);
    await recordSkillEvent(access.user.email, access.agentId, skillUploadAction, {
      projectId: access.projectId, skillId, name: upload.summary.name, version: result.version.version,
      files: upload.summary.files, madeDefault: result.madeDefault,
    }).catch((error: unknown) => console.error("skills audit write failed", error instanceof Error ? error.name : typeof error));
    return Response.json(result, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return providerFailure(error, access.projectId, "version");
  }
}
