import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));
vi.mock("../src/app/(app)/classes/[id]/settings-actions", () => ({}));
vi.mock("../src/app/(app)/classes/[id]/roster-actions", () => ({}));
vi.mock("../src/app/(app)/classes/[id]/agent-actions", () => ({}));
// A popover renders its content only while open, elsewhere in the page; here it is laid beside its button, so the
// text a sighted teacher gets can be read from the markup too.
vi.mock("antd", async (importOriginal) => {
  const antd = await importOriginal<typeof import("antd")>();
  const Popover = ({ content, children }: { content: ReactNode; children: ReactNode }) => (
    <>
      {children}
      <div data-popup="">{content}</div>
    </>
  );
  return { ...antd, Popover };
});

const { InfoTip } = await import("../src/app/(app)/classes/info-tip");
const { SettingsPanel, isFoldedField } = await import("../src/app/(app)/classes/[id]/settings-panel");
const { RosterPanel } = await import("../src/app/(app)/classes/[id]/roster-panel");
const { AgentsPanel } = await import("../src/app/(app)/classes/[id]/agents-panel");
const { ResultsPanel } = await import("../src/app/(app)/classes/[id]/results-panel");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What a tip gives: the button, the text a screen reader hears as its description, and the paragraphs of its popup. */
function tip(html: string, label: string) {
  const at = html.search(new RegExp(`<button[^>]*aria-label="${escape(label)}"`));
  if (at < 0) throw new Error(`no tip "${label}"`);
  const button = html.slice(at).match(/<button[^>]*>/)![0];
  const id = button.match(/aria-describedby="([^"]+)"/)![1];
  const copy = html.match(new RegExp(`<span id="${escape(id)}"([^>]*)>([^<]*)</span>`))!;
  const popup = html.slice(at).match(/<div data-popup="">([\s\S]*?)<\/div><\/div>/)![1];
  return { button, described: copy[2], copyAttributes: copy[1], popup: [...popup.matchAll(/<p>([^<]*)<\/p>/g)].map((m) => m[1]) };
}

/** A tip says exactly these texts, to the eye and to a screen reader, and is never disabled. */
function expectTip(html: string, label: string, texts: string[]) {
  const found = tip(html, label);
  expect(found.popup, label).toEqual(texts);
  expect(found.described, label).toBe(texts.join(" "));
  // Hidden, so the heading or legend the tip sits in does not take the text into its own name.
  expect(found.copyAttributes, label).toContain("hidden");
  expect(found.button, label).not.toContain("disabled");
}

/** Text in a visible paragraph, leaving out the popups. */
const visible = (html: string) =>
  [...html.replace(/<div data-popup="">[\s\S]*?<\/div><\/div>/g, "").matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/g)].map((m) => m[1]).join("\n");

type SettingsAgent = Parameters<typeof SettingsPanel>[0]["agents"][number];
const english: SettingsAgent = { id: "a1", name: "English", projectName: "Lang", classWide: true, students: 0, thresholds: null };
const tutor: SettingsAgent = { id: "a2", name: "Tutor", projectName: "Lang", classWide: false, students: 1, thresholds: { redThreshold: 2, yellowThreshold: 9 } };
const settingsOf = (archived: boolean, agents: SettingsAgent[] = [english, tutor], countedInputs: ("text" | "next_button" | "touch" | "attachment")[] = ["text"]) =>
  renderToStaticMarkup(
    <SettingsPanel classId="c" classCode="ABC234" archived={archived} me="t@example.test" teachers={[{ email: "t@example.test", name: null }]}
      agents={agents} settings={{ name: "A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs }} />,
  );
const foldedSummary = (html: string) => html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)![1].replace(/<[^>]+>/g, "");

describe("details behind an icon", () => {
  it("give the same text to the eye and to a screen reader, out of the heading's name", () => {
    const html = renderToStaticMarkup(<h2>Title<InfoTip label="About" texts={["One.", "Two."]} /></h2>);
    expectTip(html, "About", ["One.", "Two."]);
  });

  const settings = settingsOf(false);

  it("hold every explanation of the settings", () => {
    expectTip(settings, "說明：班級代碼", ["平板與機器人輸入這個代碼進入班級模式。重置後舊代碼立刻失效，使用舊代碼的裝置需要輸入新代碼。"]);
    expectTip(settings, "說明：統計期間", ["以台北時間計，兩天都計入；留空表示不限。"]);
    expectTip(settings, "說明：哪些輸入算一次互動", [
      "一次互動是 Agent 成功回覆、而且學生輸入不是空的一個回合；只有勾選的輸入會計入。",
      "標籤表示這種輸入能在哪裡使用：網頁（用瀏覽器開啟 agent.rcsl.online）或實體機器人。",
      "只列出學生自己選擇的輸入。Agent 回覆中的 [NEXT STEP] 標籤自動前進，以及逾時自動送出，都是事先設計好或自動發生的，不是學生的互動，一律不計入。",
    ]);
    expectTip(settings, "說明：互動警示門檻", [
      "每位學生在統計期間內、用進階設定中勾選的輸入算出的互動次數，決定他的互動狀態。",
      "持續觀察起點：少於這個次數是「需要關注」；設為 0 就不會出現。",
      "達標次數：達到這個次數是「已達標」；和起點相同就沒有「持續觀察」。",
      "門檻只決定頁面和匯出檔裡顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。",
    ]);
    expectTip(settings, "說明：各 Agent 的門檻", ["查看單一 Agent 和計算「達標 Agent」時，用這個 Agent 的門檻；沒有自訂的 Agent 沿用上方的班級門檻。全部 Agent 的互動狀態仍看加總次數和班級門檻。"]);
    expectTip(settings, "說明：共同授課老師", ["老師可以看到並管理這個班級。對方需要已經登入過 Studio，並且是管理員或已加入某個組織或專案。"]);
    expectTip(settings, "說明：封存班級", ["封存後名單與設定不能修改，班級會移到班級列表下方的「已封存」。可以隨時恢復。"]);
  });

  it("leave only the robot note of the settings in view", () => {
    const shown = visible(settings);
    for (const hidden of ["重置後舊代碼", "以台北時間計", "一次互動是", "[NEXT STEP]", "不會發送任何通知", "沿用上方的班級門檻", "登入過 Studio", "可以隨時恢復"]) expect(shown, hidden).not.toContain(hidden);
    expect(shown).toContain("機器人上的互動尚未計入");
    expect(settings).not.toContain("ant-form-item-extra");
  });

  it("keep the anchors the statistics tab links to, and the focus target", () => {
    expect(settings).toMatch(/<section id="interaction-settings"/);
    expect(settings).toMatch(/<h3 id="interaction-title" tabindex="-1"/);
    expect(settings).toMatch(/<fieldset id="agent-thresholds"/);
  });

  it("fold the rarely changed settings, saying in one line what they hold", () => {
    const folded = settings.match(/<details class="[^"]*"( open="")?>([\s\S]*?)<\/details>/)!;
    expect(folded[1], "closed at first").toBeUndefined();
    const summary = folded[2].match(/<summary[^>]*>([\s\S]*?)<\/summary>/)![1].replace(/<[^>]+>/g, "");
    expect(summary).toBe("進階設定計入 1 種輸入，共 4 種 · 1 個 Agent 自訂門檻");
    for (const inside of ['<fieldset id="agent-thresholds"', 'value="next_button"', "說明：哪些輸入算一次互動"]) expect(folded[2], inside).toContain(inside);
    for (const outside of ['name="statsFrom"', "說明：互動警示門檻"]) expect(folded[2], outside).not.toContain(outside);
    const all = ["text", "next_button", "touch", "attachment"] as const;
    expect(foldedSummary(settingsOf(false, [english], [...all]))).toBe("進階設定4 種輸入都計入 · 各 Agent 沿用班級門檻");
    expect(foldedSummary(settingsOf(false, [], [...all]))).toBe("進階設定4 種輸入都計入");
  });

  it("tell which fields sit in the folded part", () => {
    expect(isFoldedField(["countedInputs"])).toBe(true);
    expect(isFoldedField(["agentThresholds", "a1", "yellowThreshold"])).toBe(true);
    for (const name of [["name"], ["redThreshold"], ["statsTo"]]) expect(isFoldedField(name), name[0]).toBe(false);
  });

  it("list each agent's thresholds on one line", () => {
    const row = (name: string) => settings.match(new RegExp(`<li role="group"[^>]*>(?:(?!</li>)[\\s\\S])*${name}[\\s\\S]*?</li>`))![0];
    expect(row("English")).toContain("沿用班級門檻（3 與 6 次）");
    expect(row("English")).not.toContain("<input class=\"ant-input-number");
    expect(row("Tutor")).toMatch(/aria-label="Tutor：持續觀察起點"[^>]*value="2"|value="2"[^>]*aria-label="Tutor：持續觀察起點"/);
    expect(row("Tutor")).toMatch(/aria-label="Tutor：達標次數"[^>]*value="9"|value="9"[^>]*aria-label="Tutor：達標次數"/);
    expect(row("Tutor")).not.toContain("沿用班級");
    // The column names, for the eye only: each field already names its agent.
    expect(settings).toMatch(/<div class="[^"]*agentThresholdHeader[^"]*" aria-hidden="true"><span><\/span><span><\/span><span>持續觀察起點<\/span><span>達標次數<\/span><\/div>/);
  });

  it("tag each input with where it can be used", () => {
    const tagsOf = (label: string) => {
      const box = settings.match(new RegExp(`<label[^>]*ant-checkbox-wrapper[^>]*>(?:(?!</label>)[\\s\\S])*${label}(?:(?!</label>)[\\s\\S])*</label>`));
      if (!box) throw new Error(`no input ${label}`);
      return [...box[0].matchAll(/ant-tag[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]);
    };
    expect(tagsOf("打字、說話")).toEqual(["網頁", "機器人"]);
    expect(tagsOf("按下綠色的 Next 按鈕")).toEqual(["網頁"]);
    expect(tagsOf("摸機器人的身體部位")).toEqual(["網頁", "機器人"]);
    expect(tagsOf("傳送圖片或檔案")).toEqual(["網頁", "機器人"]);
  });

  it("put the co-teachers and archiving in a column beside the form", () => {
    expect(settings).toMatch(/<\/form><div class="[^"]*settingsSide[^"]*">[\s\S]*共同授課老師[\s\S]*封存班級/);
  });

  it("still explain an archived class, and keep its state in view", () => {
    const archived = settingsOf(true);
    for (const label of ["說明：班級代碼", "說明：統計期間", "說明：哪些輸入算一次互動", "說明：互動警示門檻", "說明：各 Agent 的門檻", "說明：共同授課老師"])
      expect(tip(archived, label).button, label).not.toContain("disabled");
    expect(visible(archived)).toContain("這個班級已封存");
    expect(archived).not.toContain('aria-label="說明：封存班級"');
  });

  it("hold the roster's and the agents' explanations, and drop the roster's repeated count", () => {
    const roster = renderToStaticMarkup(<RosterPanel classId="c" students={[]} studentAgents={[]} assignable={[]} />);
    expectTip(roster, "說明：名單", [
      "每位學生有自己專屬的連結，第一個用它登入的 Google 帳號會被綁定；若事先填了學生的帳號，學生登入時會自動綁定。系統不寄信，請把連結發給學生。",
      "勾選學生後可以指派個別的 Agent、重新產生連結或重置綁定；全班共用的 Agent 在「Agent 指派」分頁。",
    ]);
    expect(visible(roster)).not.toContain("系統不寄信");
    expect(roster).not.toContain("位學生，已綁定");
    const agents = renderToStaticMarkup(<AgentsPanel classId="c" archived={false} assigned={[]} assignable={[]} />);
    expectTip(agents, "說明：班級使用的 Agent", [
      "這裡指派的是全班都能用的 Agent。要讓不同學生用不同的 Agent，請到「名單」分頁勾選學生後指派；學生能用的是全班的加上自己的。",
      "只能選你所在專案中已發布的 Agent。指派之後，即使你之後離開該專案，班級仍然可以使用。",
    ]);
    expect(visible(agents)).not.toContain("即使你之後離開該專案");
  });

  const results = (overrides: Partial<Parameters<typeof ResultsPanel>[0]> = {}) =>
    renderToStaticMarkup(
      <ResultsPanel classId="c" agents={[]} agentId={null} unknownAgent={false} ownThresholds={false} status="ok" noAgents={false} rows={[]}
        redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} {...overrides} />,
    );

  it("hold the statistics' notes, leaving the period and what is counted in view", () => {
    const html = results();
    expectTip(html, "說明：互動統計", [
      "點上方的人數可以只看那些學生，再點一次取消；點一列可以看互動細項。",
      "「沒有狀態」是未綁定、帳號未知或沒有被指派 agent 的學生。",
      "只計網頁上的互動，而且只計全班或該學生被指派的 agent。機器人上的互動尚未計入。",
      "互動狀態看所有 agent 加起來的次數。達標 Agent 是學生被指派的 agent 中，次數達到該 agent 達標次數的個數。",
      "下載的 Excel 包含全部學生，不套用搜尋和狀態篩選。",
      "門檻只決定頁面和匯出檔裡顯示的互動狀態，不會發送任何通知。互動次數代表參與程度，不代表學習成效。",
    ]);
    expect(visible(html)).not.toContain("不代表學習成效");
    expect(html).toContain("不限期間 · 只計網頁上、有指派的 Agent（機器人尚未計入）");
    // The count of rows shown stays a live region beside the tools.
    expect(html).toMatch(/<span role="status">顯示 0 位，共 0 位學生<\/span>/);
  });

  it("count each status on a card that filters the table, in place of a status menu", () => {
    const html = results();
    const group = html.match(/<div role="group"[^>]*aria-label="全班互動概況"[^>]*>([\s\S]*?)<\/div>/)![1];
    const cards = [...group.matchAll(/<button type="button"[^>]*aria-pressed="(true|false)"[^>]*aria-label="([^"]+)"/g)].map((m) => [m[2], m[1]]);
    expect(cards).toEqual([["需要關注 0 位", "false"], ["持續觀察 0 位", "false"], ["已達標 0 位", "false"], ["沒有狀態 0 位", "false"]]);
    expect(html).not.toContain("依互動狀態篩選");
    expect(results({ matrix: { rows: [], attainment: {} } })).not.toContain("全班互動概況");
  });

  it("say a class has no agent before its figures", () => {
    const html = results({ noAgents: true });
    const alert = html.indexOf("這個班還沒有指派 agent，沒有用量可看。");
    expect(alert).toBeGreaterThan(-1);
    expect(alert).toBeLessThan(html.indexOf("不限期間"));
    expect(html).not.toContain("全班互動概況");
  });
});
