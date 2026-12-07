import { z } from "zod";
import { registryText } from "./input-text";
import type { KeyTarget } from "./project-keys";

// The shape is checked before anything reaches OpenAI, and the messages name the field, never the value.
const projectKeyText = z.string().trim().regex(/^[A-Za-z0-9_-]{20,300}$/, "金鑰格式不正確");
const organizationIdText = z.string().trim().regex(/^org-[A-Za-z0-9]+$/, "組織 ID 的格式應為 org-…");

const addKeySchema = z
  .object({
    key: projectKeyText,
    projectId: z.string().min(1).optional(),
    organizationId: z.string().min(1).optional(),
    newOrganization: z.object({ id: organizationIdText, name: registryText }).optional(),
    projectName: registryText.max(150, "專案名稱過長").optional(),
  })
  // Exactly one way to say where the key goes: an existing project, a new project in an organization, or a new
  // organization with its first project.
  .refine(
    (value) =>
      (value.projectId !== undefined && value.organizationId === undefined && value.newOrganization === undefined && value.projectName === undefined) ||
      (value.projectId === undefined && value.organizationId !== undefined && value.newOrganization === undefined && value.projectName !== undefined) ||
      (value.projectId === undefined && value.organizationId === undefined && value.newOrganization !== undefined && value.projectName !== undefined),
    "請選擇專案、選擇組織並輸入新專案名稱，或輸入新組織與新專案名稱",
  );

export function parseAddKeyInput(input: unknown): { key: string; target: KeyTarget } {
  const value = addKeySchema.parse(input);
  if (value.projectId !== undefined) return { key: value.key, target: { projectId: value.projectId } };
  if (value.newOrganization !== undefined) return { key: value.key, target: { newOrganization: value.newOrganization, projectName: value.projectName! } };
  return { key: value.key, target: { organizationId: value.organizationId!, projectName: value.projectName! } };
}
