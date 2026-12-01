import "server-only";
import { getAgent } from "@/lib/agents";
import { can, getCurrentUser } from "@/lib/authz";
import { ProviderError } from "./openai-tool-files";
import { fromOwnSite } from "./request-origin";
import { maxSkillZipBytes, inspectSkillZip, SkillPackageError, type SkillSummary } from "./skill-package";
import { canResolveToolFileKey, toolFileKey } from "./tool-file-credentials";

/** Every failure goes through this so the translation test sees each message. */
export function failure(error: string, status: number) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

type AgentContext = { params: Promise<{ id: string }> };

/**
 * Project editors manage the skills of the agent's OpenAI project. A change must come from this site's own pages,
 * and a stopped agent or project takes none.
 */
export async function skillAccess(request: Request, context: AgentContext, change: boolean, allowArchived = false) {
  if (change && !fromOwnSite(request)) return failure("只能從 RCSL Agent Studio 管理 skills", 403);
  const user = await getCurrentUser();
  if (!user) return failure("請先登入", 401);
  const { id } = await context.params;
  const found = await getAgent(id);
  if (!found || !can(user, found.agent.projectId, "editor")) return failure("沒有專案編輯權限", 403);
  if (change && ((found.agent.archivedAt && !allowArchived) || !found.projectActive)) return failure("此 Agent 或專案已停用，無法管理 skills", 409);
  const projectId = found.agent.projectId;
  if (!canResolveToolFileKey(projectId)) return failure("專案尚未啟用 OpenAI 憑證查詢", 503);
  try {
    const key = await toolFileKey(projectId);
    return key ? { user, agentId: id, projectId, key } : failure("專案的憑證已失效，請聯絡管理員", 503);
  } catch (error) {
    console.error(`skills credential lookup failed for ${projectId}`, error instanceof Error ? error.name : typeof error);
    return failure("暫時無法讀取專案憑證，請稍後重試", 503);
  }
}

/** Maps a provider failure to a message the editor can act on, and logs its cause (never the key). */
export function providerFailure(error: unknown, projectId: string, what: string) {
  const detail = error instanceof ProviderError
    ? { status: error.status, code: error.code, type: error.type }
    : { name: error instanceof Error ? error.name : typeof error };
  console.error(`skills ${what} failed for ${projectId}`, detail);
  if (error instanceof ProviderError) {
    if (error.status === 401 || error.status === 403 || error.code === "project_mismatch") {
      return failure("專案的憑證無法使用，請聯絡管理員", 503);
    }
    if (error.status === 404) return failure("找不到這個 skill 或版本，可能已被刪除", 404);
    if (error.status === 429) return failure("OpenAI 目前請求過多，請稍後再試", 429);
    if (error.status === 409) return failure("目前無法執行這個操作，請重新整理後再試", 409);
    if (error.status === 400 || error.status === 413 || error.status === 415 || error.status === 422) {
      return failure("OpenAI 拒絕了這個 skill 套件，請確認內容符合格式後再試", 422);
    }
  } else if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return failure("OpenAI 回應逾時，請稍後再試", 504);
  }
  return failure("暫時無法連線到 OpenAI Skills，請稍後再試", 502);
}

/** Reads and checks the zip of an upload request. A malformed one is explained, not forwarded. */
export async function readSkillUpload(request: Request): Promise<{ bytes: Uint8Array; filename: string; summary: SkillSummary; form: FormData } | Response> {
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > maxSkillZipBytes + 65536) {
    return failure("ZIP 檔不可超過 50 MB", 413);
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return failure("無法讀取檔案", 400);
  }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) return failure("請選擇一個 ZIP 檔", 400);
  if (file.size > maxSkillZipBytes) return failure("ZIP 檔不可超過 50 MB", 413);
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return { bytes, filename: file.name || "skill.zip", summary: inspectSkillZip(bytes), form };
  } catch (error) {
    if (error instanceof SkillPackageError) return failure(error.message, 422);
    throw error;
  }
}
