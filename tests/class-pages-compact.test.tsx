import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));
vi.mock("../src/app/(app)/classes/[id]/settings-actions", () => ({}));
vi.mock("../src/app/(app)/classes/[id]/roster-actions", () => ({}));
vi.mock("../src/app/(app)/classes/[id]/agent-actions", () => ({}));

const { InfoTip } = await import("../src/app/(app)/classes/info-tip");
const { SettingsPanel } = await import("../src/app/(app)/classes/[id]/settings-panel");
const { RosterPanel } = await import("../src/app/(app)/classes/[id]/roster-panel");
const { AgentsPanel } = await import("../src/app/(app)/classes/[id]/agents-panel");
const { ResultsPanel } = await import("../src/app/(app)/classes/[id]/results-panel");

/** The text a button labelled `label` is described by, through aria-describedby, as a screen reader hears it. */
function described(html: string, label: string): string {
  const button = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`))?.[0];
  if (!button) throw new Error(`no button "${label}"`);
  const id = button.match(/aria-describedby="([^"]+)"/)![1];
  return html.match(new RegExp(`<span id="${id.replace(/[^\w-]/g, (c) => `\\${c}`)}"[^>]*>([^<]*)</span>`))![1];
}
/** Text in a visible paragraph, as opposed to one kept for screen readers only. */
const visible = (html: string) => [...html.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)].map((m) => m[1]).join("\n");

describe("details behind an icon", () => {
  it("describe the icon's button with every text, kept out of sight", () => {
    const html = renderToStaticMarkup(<InfoTip label="About" texts={["One.", "Two."]} />);
    expect(described(html, "About")).toBe("One. Two.");
    expect(html).toMatch(/<span id="[^"]+" class="[^"]*srOnly[^"]*">One\. Two\.<\/span>/);
  });

  const settings = renderToStaticMarkup(
    <SettingsPanel classId="c" classCode="ABC234" archived={false} me="t@example.test" teachers={[{ email: "t@example.test", name: null }]} agents={[]}
      settings={{ name: "A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text"] }} />,
  );

  it("hold the settings' explanations, leaving only the robot note in view", () => {
    expect(described(settings, "說明：班級代碼")).toContain("重置後舊代碼立刻失效");
    expect(described(settings, "說明：統計期間")).toBe("以台北時間計，兩天都計入；留空表示不限。");
    expect(described(settings, "說明：哪些輸入算一次互動")).toContain("[NEXT STEP]");
    const thresholds = described(settings, "說明：互動警示門檻");
    for (const part of ["持續觀察起點：少於這個次數", "達標次數：達到這個次數", "不會發送任何通知"]) expect(thresholds).toContain(part);
    expect(described(settings, "說明：各 Agent 的門檻")).toContain("沿用上方的班級門檻");
    expect(described(settings, "說明：共同授課老師")).toContain("登入過 Studio");
    expect(described(settings, "說明：封存班級")).toContain("可以隨時恢復");
    const shown = visible(settings);
    for (const hidden of ["重置後舊代碼", "以台北時間計", "[NEXT STEP]", "不會發送任何通知", "登入過 Studio", "可以隨時恢復"]) expect(shown, hidden).not.toContain(hidden);
    expect(shown).toContain("機器人上的互動尚未計入");
    expect(settings).not.toContain("ant-form-item-extra");
  });

  it("put the co-teachers and archiving beside the form", () => {
    expect(settings).toMatch(/<aside class="[^"]*settingsSide[^"]*">[\s\S]*共同授課老師[\s\S]*封存班級[\s\S]*<\/aside>/);
  });

  it("keep the archived state itself in view", () => {
    const archived = renderToStaticMarkup(
      <SettingsPanel classId="c" classCode="ABC234" archived me="t@example.test" teachers={[]} agents={[]}
        settings={{ name: "A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text"] }} />,
    );
    expect(visible(archived)).toContain("這個班級已封存");
    expect(archived).not.toContain('aria-label="說明：封存班級"');
  });

  it("hold the roster's and the agents' explanations, and drop the roster's repeated count", () => {
    const roster = renderToStaticMarkup(<RosterPanel classId="c" students={[]} studentAgents={[]} assignable={[]} />);
    expect(described(roster, "說明：名單")).toContain("系統不寄信");
    expect(visible(roster)).not.toContain("系統不寄信");
    expect(roster).not.toContain("位學生，已綁定");
    const agents = renderToStaticMarkup(<AgentsPanel classId="c" archived={false} assigned={[]} assignable={[]} />);
    expect(described(agents, "說明：班級使用的 Agent")).toContain("即使你之後離開該專案");
    expect(visible(agents)).not.toContain("即使你之後離開該專案");
  });

  it("hold the statistics' notes, leaving the period and the web-only scope in view", () => {
    const html = renderToStaticMarkup(
      <ResultsPanel classId="c" agents={[]} agentId={null} unknownAgent={false} ownThresholds={false} status="ok" noAgents={false} rows={[]}
        redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
    );
    const notes = described(html, "說明：互動統計");
    for (const part of ["機器人上的互動尚未計入", "互動狀態看所有 agent 加起來的次數", "不套用搜尋和狀態篩選", "不代表學習成效"]) expect(notes).toContain(part);
    expect(visible(html)).not.toContain("不代表學習成效");
    expect(html).toContain("不限期間 · 只計網頁互動（機器人尚未計入）");
    // The count of rows shown stays a live region beside the tools.
    expect(html).toMatch(/<span role="status">顯示 0 位，共 0 位學生<\/span>/);
  });
});
