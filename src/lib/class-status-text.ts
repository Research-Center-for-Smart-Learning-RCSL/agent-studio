import { lightRanges, type Light, type LightRange } from "./class-report";

type Translate = (key: string, values?: unknown[]) => string;

/** The words a teacher sees for each status, on the page and in the workbook alike. */
export function statusLabels(t: Translate): Record<Light, string> {
  return { red: t("需要關注"), yellow: t("持續觀察"), green: t("已達標") };
}

/** "0–2 次", "6 次以上", or "此狀態停用" for a status the thresholds leave empty. */
export function rangeText(range: LightRange | null, t: Translate): string {
  if (range === null) return t("此狀態停用");
  if (range.to === null) return t("{0} 次以上", [range.from]);
  if (range.to === range.from) return t("{0} 次", [range.from]);
  return t("{0}–{1} 次", [range.from, range.to]);
}

/** Every status with its range on one line, for the facts above the table and the workbook's notes. */
export function rangesSummary(red: number, yellow: number, t: Translate): string {
  const ranges = lightRanges(red, yellow);
  return [
    t("需要關注 {0}", [rangeText(ranges.red, t)]),
    t("持續觀察 {0}", [rangeText(ranges.yellow, t)]),
    t("已達標 {0}", [rangeText(ranges.green, t)]),
  ].join(" · ");
}

/**
 * The selector's text for each agent: the name and the project, plus the id when two agents would read the same. A
 * string, because the select announces a string label and otherwise reads out the value, the agent's id.
 */
export function agentLabels(agents: readonly { id: string; name: string; projectName: string }[], t: Translate): Map<string, string> {
  const base = (agent: (typeof agents)[number]) => t("{0}（{1}）", [agent.name, agent.projectName]);
  const seen = new Map<string, number>();
  for (const agent of agents) seen.set(base(agent), (seen.get(base(agent)) ?? 0) + 1);
  return new Map(agents.map((agent) => [agent.id, (seen.get(base(agent)) ?? 0) > 1 ? `${base(agent)} ${agent.id}` : base(agent)]));
}
