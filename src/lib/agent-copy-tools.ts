import { attachmentNames, toolAttachments, withAttachmentNames } from "./tool-attachments";
import { toolSkills } from "./tool-skills";

type Tool = Record<string, unknown>;

/** What a cross-project copy had to leave behind, in terms a person can look up in the source agent. */
export type RemovedResources = {
  /** File names (or IDs when no name was recorded) attached to code interpreter or shell tools. */
  files: string[];
  /** One entry per vector store: the names of the files indexed in it, or its ID. */
  searches: string[];
  /** Skill IDs; their names live in the source project's OpenAI account. */
  skills: string[];
  /** Tools dropped because they cannot work without what was removed. */
  tools: string[];
};

export const noRemovedResources = (): RemovedResources => ({ files: [], searches: [], skills: [], tools: [] });

export const removedAny = (removed: RemovedResources) => Object.values(removed).some((list) => list.length > 0);

const containerKey = (tool: Tool) => (tool.type === "code_interpreter" ? "container" : "environment");

/**
 * Files, vector stores and skills belong to one project's OpenAI account, so a copy in another project would
 * point at resources that account cannot see. OpenAI does not return the bytes of uploaded files, which rules
 * out re-uploading them, so the references are removed instead and reported.
 */
export function withoutProjectResources(tools: Tool[]): { tools: Tool[]; removed: RemovedResources } {
  const removed = noRemovedResources();
  const kept: Tool[] = [];
  for (const original of tools) {
    let tool = original;
    const attachments = toolAttachments(tool);
    if (attachments && attachments.refs.length > 0) {
      const names = attachmentNames(tool);
      if (attachments.kind === "vectorStore") {
        for (const id of attachments.refs) removed.searches.push(names[id]?.join(", ") || id);
        removed.tools.push(String(tool.type));
        continue;
      }
      for (const id of attachments.refs) removed.files.push(...(names[id]?.length ? names[id] : [id]));
      const key = containerKey(tool);
      const container = tool[key] as Tool;
      const rest = Object.fromEntries(Object.entries(container).filter(([field]) => field !== "file_ids"));
      tool = withAttachmentNames({ ...tool, [key]: rest }, [], {});
    }
    const skills = toolSkills(tool);
    if (skills && skills.ids.length > 0) {
      removed.skills.push(...skills.ids);
      tool = skills.apply([]);
    }
    kept.push(tool);
  }
  for (const key of ["files", "searches", "skills", "tools"] as const) removed[key] = [...new Set(removed[key])];
  return { tools: kept, removed };
}
