import { deleteSkillVersion, getSkill, skillArchive, skillVersionPattern } from "@/lib/openai-skills";
import { readSkillBundle, SkillPackageError } from "@/lib/skill-package";
import { failure, providerFailure, skillAccess } from "@/lib/skill-route";
import { recordSkillEvent } from "@/lib/tool-file-usage";
import { toolSkillId } from "@/lib/tool-skills";

type VersionRoute = RouteContext<"/api/agents/[id]/skills/[skillId]/versions/[version]">;

const noStore = { "Cache-Control": "no-store" };

/** The files and SKILL.md of one version, or with ?download=1 the zip itself. */
export async function GET(request: Request, context: VersionRoute) {
  const access = await skillAccess(request, context, false);
  if (access instanceof Response) return access;
  const { skillId, version } = await context.params;
  if (!toolSkillId.test(skillId)) return failure("skill ID 無效", 400);
  if (!skillVersionPattern.test(version)) return failure("版本號無效", 400);
  try {
    const bytes = await skillArchive(access, skillId, version);
    if (new URL(request.url).searchParams.get("download") === "1") {
      return new Response(bytes as BodyInit, {
        headers: {
          ...noStore,
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${skillId}-v${version}.zip"`,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    return Response.json(readSkillBundle(bytes), { headers: noStore });
  } catch (error) {
    if (error instanceof SkillPackageError) return failure(error.message, 422);
    return providerFailure(error, access.projectId, "content");
  }
}

/** Deletes one version. The default version stays: another must be chosen first. */
export async function DELETE(request: Request, context: VersionRoute) {
  const access = await skillAccess(request, context, true);
  if (access instanceof Response) return access;
  const { skillId, version } = await context.params;
  if (!toolSkillId.test(skillId)) return failure("skill ID 無效", 400);
  if (!skillVersionPattern.test(version)) return failure("版本號無效", 400);
  try {
    const skill = await getSkill(access, skillId);
    if (skill.defaultVersion === version) return failure("預設版本不能刪除，請先把其他版本設為預設", 409);
    await deleteSkillVersion(access, skillId, version);
    await recordSkillEvent(access.user.email, access.agentId, "skills.delete_version", {
      projectId: access.projectId, skillId, name: skill.name, version,
    }).catch((error: unknown) => console.error("skills audit write failed", error instanceof Error ? error.name : typeof error));
    return Response.json({ deleted: true }, { headers: noStore });
  } catch (error) {
    return providerFailure(error, access.projectId, "delete version");
  }
}
