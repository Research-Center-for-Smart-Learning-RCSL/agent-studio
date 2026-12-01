type Tool = Record<string, unknown>;

export const toolSkillId = /^skill_[A-Za-z0-9_-]+$/;
/** A skill reference without a version follows the skill's default; otherwise it names "latest" or one version. */
export const toolSkillVersion = /^(latest|[0-9]{1,9})$/;
export const maxToolSkills = 20;

function isObject(value: unknown): value is Tool {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

const isReference = (entry: unknown): entry is Tool & { skill_id: string } =>
  isObject(entry) && entry.type === "skill_reference" && typeof entry.skill_id === "string";

/**
 * Skill references of a hosted shell tool that runs in an automatic container.
 * Other tools, and shells with a different environment, take no skills here.
 */
export function toolSkills(tool: Tool) {
  if (tool.type !== "shell") return null;
  const environment = tool.environment == null ? { type: "container_auto" } : tool.environment;
  if (!isObject(environment) || environment.type !== "container_auto") return null;
  const entries = Array.isArray(environment.skills) ? environment.skills : [];
  const references = entries.filter(isReference);
  const build = (skills: unknown[]) => {
    const rest = Object.fromEntries(Object.entries(environment).filter(([key]) => key !== "skills"));
    return { ...tool, environment: skills.length ? { ...rest, skills } : rest };
  };
  return {
    ids: references.map((entry) => entry.skill_id),
    /** The pinned version of each reference; absent means the skill's default. */
    versions: Object.fromEntries(references.flatMap((entry) => (typeof entry.version === "string" || typeof entry.version === "number" ? [[entry.skill_id, String(entry.version)]] : []))) as Record<string, string | undefined>,
    // Any entry that is not a plain reference (for example an inline skill) must survive a selection change untouched.
    apply: (ids: string[]) => {
      const kept = entries.filter((entry) => !isReference(entry));
      const next = ids.map((id) => references.find((entry) => entry.skill_id === id) ?? { type: "skill_reference", skill_id: id });
      return build([...next, ...kept]);
    },
    /** Pins one reference to a version, or clears the pin so it follows the default again. */
    setVersion: (id: string, version: string | undefined) => build(entries.map((entry) => {
      if (!isReference(entry) || entry.skill_id !== id) return entry;
      const rest = Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "version"));
      return version ? { ...rest, version } : rest;
    })),
  };
}
