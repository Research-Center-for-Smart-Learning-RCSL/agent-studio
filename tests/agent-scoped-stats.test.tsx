import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { reportRows, type ReportSettings } from "../src/lib/class-report";
import { classReportSheets, reportFileName } from "../src/lib/class-report-sheet";
import { agentLabels } from "../src/lib/class-status-text";
import { agentThresholdFormValues, agentThresholdsInput, classSettingsSchema } from "../src/lib/class-settings-input";
import { xlsx } from "../src/lib/xlsx";
import { grid, readXlsx } from "./support/read-xlsx";
import { addUp, type UsageItem } from "../src/lib/class-usage-rules";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { ResultsPanel, filterRows, matchesStudent, resultsHref } = await import("../src/app/(app)/classes/[id]/results-panel");

const usage = (account: string, agent: string, text: number): UsageItem => ({ account, agent, turns: { text }, conversations: text > 0 ? 1 : 0, lastUsed: text > 0 ? "2026-12-02T10:00:00.000+08:00" : null });
const student = (rosterId: string, sub: string | null = `sub-${rosterId}`) => ({ rosterId, studentNo: rosterId, name: `Student ${rosterId}`, boundEmail: sub === null ? null : `${rosterId}@example.com`, boundSub: sub });
const textOnly = { countedInputs: ["text"] as const, redThreshold: 3, yellowThreshold: 6 } satisfies ReportSettings;

// The example of #97: thresholds of 3 and 6, three agents for the class and D without Science.
const classAgents = new Set(["english", "math", "science"]);
const exampleStudents = ["A", "B", "C"].map((id) => student(id));
const exampleItems = [
  usage("sub-A", "english", 18), usage("sub-A", "math", 0), usage("sub-A", "science", 0),
  usage("sub-B", "english", 6), usage("sub-B", "math", 6), usage("sub-B", "science", 6),
  usage("sub-C", "english", 4), usage("sub-C", "math", 4), usage("sub-C", "science", 4),
];

describe("adding up a class by agent", () => {
  const counts = addUp(exampleStudents, classAgents, new Map(), exampleItems);

  it("keeps 18/0/0 and 6/6/6 apart although both total 18", () => {
    const [a, b] = counts;
    expect([a.byKind.text, b.byKind.text]).toEqual([18, 18]);
    expect(Object.fromEntries(Object.entries(a.byAgent).map(([id, f]) => [id, f.byKind.text]))).toEqual({ english: 18, math: 0, science: 0 });
    expect(Object.fromEntries(Object.entries(b.byAgent).map(([id, f]) => [id, f.byKind.text]))).toEqual({ english: 6, math: 6, science: 6 });
  });

  it("lists every agent the student may use, with zeros for one Logs said nothing about", () => {
    const [row] = addUp([student("A")], classAgents, new Map(), [usage("sub-A", "english", 2)]);
    expect(Object.keys(row.byAgent).sort()).toEqual(["english", "math", "science"]);
    expect(row.byAgent.math).toEqual({ byKind: { text: 0, next_button: 0, touch: 0, attachment: 0 }, conversations: 0, lastUsed: null });
  });

  it("counts an agent the student has from the class and as their own once", () => {
    const [row] = addUp([student("A")], new Set(["english"]), new Map([["A", new Set(["english", "own"])]]), [usage("sub-A", "english", 5), usage("sub-A", "own", 2)]);
    expect(Object.keys(row.byAgent).sort()).toEqual(["english", "own"]);
    expect(row.byKind.text).toBe(7);
    expect(row.byAgent.english.byKind.text).toBe(5);
  });

  it("keeps another student's own agent out of a student's agents", () => {
    const own = new Map([["B", new Set(["private"])]]);
    const [a, b] = addUp([student("A"), student("B")], new Set(["english"]), own, [usage("sub-A", "private", 9), usage("sub-B", "private", 4)]);
    expect(Object.keys(a.byAgent)).toEqual(["english"]);
    expect(a.byKind.text).toBe(0);
    expect(b.byAgent.private.byKind.text).toBe(4);
  });

  it("gives a student who cannot be looked up no agents", () => {
    const [unbound, unknown] = addUp([student("U", null), { ...student("N"), boundSub: null }], classAgents, new Map(), exampleItems);
    expect([unbound.byAgent, unknown.byAgent]).toEqual([{}, {}]);
  });
});

describe("the report on every agent", () => {
  const counts = addUp([...exampleStudents, student("D")], new Set(), new Map([...["A", "B", "C"].map((id) => [id, classAgents] as const), ["D", new Set(["english", "math"])]]), [
    ...exampleItems, usage("sub-D", "english", 12), usage("sub-D", "math", 8),
  ]);

  it("counts the agents that reached their target, out of the student's own agents, as in #97", () => {
    expect(reportRows(counts, textOnly).map((row) => [row.rosterId, row.targets])).toEqual([
      ["A", { met: 1, of: 3 }],
      ["B", { met: 3, of: 3 }],
      ["C", { met: 0, of: 3 }],
      ["D", { met: 2, of: 2 }],
    ]);
  });

  it("keeps the overall status on the total and the class's thresholds", () => {
    const rows = reportRows(counts, { ...textOnly, agentThresholds: new Map([["english", { redThreshold: 50, yellowThreshold: 60 }]]) });
    expect(rows.map((row) => row.light)).toEqual(["green", "green", "green", "green"]);
  });

  it("uses an agent's own target for whether that agent was met", () => {
    const rows = reportRows(counts, { ...textOnly, agentThresholds: new Map([["english", { redThreshold: 10, yellowThreshold: 20 }]]) });
    expect(rows.map((row) => row.targets?.met)).toEqual([0, 2, 0, 1]);
  });

  it("has no targets for a student without a light", () => {
    const [row] = reportRows(addUp([student("U", null)], classAgents, new Map(), []), textOnly);
    expect(row.targets).toBeNull();
  });
});

describe("the report on one agent", () => {
  const own = new Map([["B", new Set(["private"])]]);
  const counts = addUp([student("A"), student("B"), student("U", null)], new Set(["english"]), own, [usage("sub-A", "english", 4), usage("sub-B", "english", 1), usage("sub-B", "private", 7)]);

  it("shows that agent's figures with the class's thresholds when it has none of its own", () => {
    const rows = reportRows(counts, textOnly, "english");
    expect(rows.map((row) => [row.state, row.effective, row.light, row.targets])).toEqual([
      ["ready", 4, "yellow", null],
      ["ready", 1, "red", null],
      ["unbound", 0, null, null],
    ]);
  });

  it("uses the agent's own thresholds", () => {
    const rows = reportRows(counts, { ...textOnly, agentThresholds: new Map([["english", { redThreshold: 1, yellowThreshold: 4 }]]) }, "english");
    expect(rows.map((row) => row.light)).toEqual(["green", "yellow", null]);
  });

  it("gives a student who was not given the agent neither figures nor a status", () => {
    const [a, b] = reportRows(counts, textOnly, "private");
    expect(a).toMatchObject({ state: "notAssigned", effective: 0, conversations: 0, lastUsed: null, light: null });
    expect(b).toMatchObject({ state: "ready", effective: 7, light: "green" });
  });

  it("calls a student with no agents at all not assigned too", () => {
    const [row] = reportRows(addUp([student("A")], new Set(), new Map(), []), textOnly, "english");
    expect(row.state).toBe("notAssigned");
  });
});

describe("the settings of the per-agent thresholds", () => {
  const base = { name: "Class", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text"] };
  const parse = (agentThresholds: unknown) => classSettingsSchema.safeParse({ ...base, agentThresholds });

  it("leaves them alone when a page does not send them", () => {
    const parsed = classSettingsSchema.safeParse(base);
    expect(parsed.success && parsed.data.agentThresholds).toBeUndefined();
  });

  it("takes a list of agents with ordered thresholds", () => {
    expect(parse([]).success).toBe(true);
    expect(parse([{ agentId: "agt_1", redThreshold: 0, yellowThreshold: 0 }, { agentId: "agt_2", redThreshold: 5, yellowThreshold: 1000 }]).success).toBe(true);
  });

  it("refuses a target below the start, a value out of range, a repeated agent and a missing id", () => {
    for (const bad of [
      [{ agentId: "agt_1", redThreshold: 5, yellowThreshold: 4 }],
      [{ agentId: "agt_1", redThreshold: -1, yellowThreshold: 4 }],
      [{ agentId: "agt_1", redThreshold: 1, yellowThreshold: 1001 }],
      [{ agentId: "agt_1", redThreshold: 1.5, yellowThreshold: 4 }],
      [{ agentId: "agt_1", redThreshold: 1, yellowThreshold: 4 }, { agentId: "agt_1", redThreshold: 2, yellowThreshold: 4 }],
      [{ agentId: "", redThreshold: 1, yellowThreshold: 4 }],
      "x",
      null,
    ]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("sends only the ticked agents, in the order of the list", () => {
    const agents = [{ id: "b" }, { id: "a" }, { id: "c" }];
    expect(
      agentThresholdsInput(agents, {
        a: { custom: true, redThreshold: 1, yellowThreshold: 2 },
        b: { custom: true, redThreshold: 3, yellowThreshold: 4 },
        c: { custom: false, redThreshold: 5, yellowThreshold: 6 },
      }),
    ).toEqual([{ agentId: "b", redThreshold: 3, yellowThreshold: 4 }, { agentId: "a", redThreshold: 1, yellowThreshold: 2 }]);
    expect(agentThresholdsInput(agents, undefined)).toEqual([]);
  });
});

describe("the statistics tab narrowed to one agent", () => {
  const classId = "11111111-1111-4111-8111-111111111111";
  const agents = [{ id: "english", name: "English", projectName: "Lang", classWide: true, students: 0, own: false }, { id: "private", name: "Tutor", projectName: "Lang", classWide: false, students: 2, own: true }];
  const own = new Map([["B", new Set(["private"])]]);
  const counts = addUp([student("A"), student("B")], new Set(["english"]), own, [usage("sub-A", "english", 4), usage("sub-B", "private", 7)]);
  const render = (agentId: string | null, ownThresholds = false, unknownAgent = false) =>
    renderToStaticMarkup(
      <ResultsPanel classId={classId} agents={agents} agentId={agentId} unknownAgent={unknownAgent} ownThresholds={ownThresholds} status="ok" noAgents={false}
        rows={reportRows(counts, textOnly, agentId)} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
    );

  it("downloads the same scope it shows", () => {
    expect(render("private")).toContain(`href="/api/classes/${classId}/results?agent=private"`);
    expect(render(null)).toContain(`href="/api/classes/${classId}/results"`);
  });

  it("marks a student who was not given the agent and leaves out the targets column", () => {
    const html = render("private");
    expect(html).toContain("未指派此 agent");
    expect(html).not.toContain("達標 Agent</");
    expect(html).toContain("只計這個 agent 的互動");
  });

  it("shows the targets column on the overview", () => {
    // The header cell, not the line above the table or the tip, which name the column too.
    expect(render(null)).toContain("達標 Agent</span>");
  });

  it("says whose thresholds the statuses use", () => {
    expect(render("private", true)).toContain("（此 Agent 自訂）");
    expect(render("private", false)).toContain("（沿用班級門檻）");
    expect(render(null)).not.toContain("沿用班級門檻");
  });

  it("says so when the address named an agent the class does not have", () => {
    expect(render(null, false, true)).toContain("這個班級的統計沒有網址裡的 Agent");
  });

  it("builds an address that keeps the scope", () => {
    expect(resultsHref(classId, null)).toBe(`/classes/${classId}?tab=results`);
    expect(resultsHref(classId, "pmpt_a&b")).toBe(`/classes/${classId}?tab=results&agent=pmpt_a%26b`);
  });
});

describe("finding a student in the table", () => {
  const row = { studentNo: "41200001", name: "Wang Ｘiao" };
  it("matches the number or the name, ignoring case and width", () => {
    expect(matchesStudent(row, "")).toBe(true);
    expect(matchesStudent(row, " 4120 ")).toBe(true);
    expect(matchesStudent(row, "xiao")).toBe(true);
    expect(matchesStudent(row, "lin")).toBe(false);
  });
});

describe("the file name of a report on one agent", () => {
  it("names the agent", () => {
    const t = (key: string) => key;
    expect(reportFileName("Section A", "2026-12-13 09:05", t, "English/Tutor")).toBe("Section A_互動統計_English-Tutor_2026-12-13.xlsx");
    expect(reportFileName("Section A", "2026-12-13 09:05", t)).toBe("Section A_互動統計_2026-12-13.xlsx");
  });
});

describe("what review asked to pin down", () => {
  const two = (account: string, agent: string, text: number, conversations: number, day: string): UsageItem => ({ account, agent, turns: { text }, conversations, lastUsed: `${day}T10:00:00.000+08:00` });

  it("keeps a true zero for a student who was given the agent and did nothing, apart from one who was not given it", () => {
    const own = new Map([["B", new Set(["private"])]]);
    const counts = addUp([student("A"), student("B")], new Set(["english"]), own, [usage("sub-B", "private", 3)]);
    const [a, b] = reportRows(counts, textOnly, "english");
    expect(a).toMatchObject({ state: "ready", effective: 0, conversations: 0, lastUsed: null, light: "red" });
    expect(b).toMatchObject({ state: "ready", effective: 0, light: "red" });
    const [pa, pb] = reportRows(counts, textOnly, "private");
    expect(pa).toMatchObject({ state: "notAssigned", light: null });
    expect(pb).toMatchObject({ state: "ready", effective: 3, light: "yellow" });
  });

  it("takes conversations, average turns and last use from the agent, not from the student's total", () => {
    const counts = addUp([student("A")], new Set(["english", "math"]), new Map(), [two("sub-A", "english", 8, 2, "2026-12-01"), two("sub-A", "math", 9, 3, "2026-12-09")]);
    const [english] = reportRows(counts, textOnly, "english");
    expect(english).toMatchObject({ effective: 8, conversations: 2, averageTurns: 4, lastUsed: "2026-12-01" });
    const [all] = reportRows(counts, textOnly);
    expect(all).toMatchObject({ effective: 17, conversations: 5, averageTurns: 3.4, lastUsed: "2026-12-09" });
  });

  it("keeps an unknown account and an unbound student as they are on one agent", () => {
    const counts = addUp([student("U", null), { ...student("N"), boundSub: null }], new Set(["english"]), new Map(), []);
    expect(reportRows(counts, textOnly, "english").map((row) => [row.state, row.light])).toEqual([["unbound", null], ["noAccount", null]]);
  });

  it("does not take a name the prototype has for an agent, in Logs' answer or in the report", () => {
    const [row] = addUp([student("A")], new Set(["english"]), new Map(), [usage("sub-A", "toString", 9), usage("sub-A", "constructor", 9), usage("sub-A", "english", 1)]);
    expect(row.byKind.text).toBe(1);
    expect(Object.keys(row.byAgent)).toEqual(["english"]);
    expect(reportRows([row], textOnly, "constructor")[0]).toMatchObject({ state: "notAssigned", effective: 0 });
  });

  it("sends nothing of the per-agent figures to the page", () => {
    const counts = addUp([student("A")], new Set(["english"]), new Map(), [usage("sub-A", "english", 1)]);
    expect(reportRows(counts, textOnly)[0]).not.toHaveProperty("byAgent");
    expect(reportRows(counts, textOnly, "english")[0]).not.toHaveProperty("byAgent");
  });

  it("filters by status, including the students who have none", () => {
    const own = new Map([["B", new Set(["private"])]]);
    const counts = addUp([student("A"), student("B"), student("U", null)], new Set(["english"]), own, [usage("sub-A", "english", 9), usage("sub-B", "english", 1)]);
    const rows = reportRows(counts, textOnly);
    const ids = (status: Parameters<typeof filterRows>[2], query = "") => filterRows(rows, query, status).map((row) => row.rosterId);
    expect(ids("all")).toEqual(["A", "B", "U"]);
    expect(ids("green")).toEqual(["A"]);
    expect(ids("red")).toEqual(["B"]);
    expect(ids("yellow")).toEqual([]);
    expect(ids("none")).toEqual(["U"]);
    expect(ids("all", "b")).toEqual(["B"]);
    expect(filterRows(reportRows(counts, textOnly, "private"), "", "none").map((row) => row.rosterId)).toEqual(["A", "U"]);
  });

  it("labels the selector's agents with text, and tells apart two that would read the same", () => {
    const t = (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));
    const labels = agentLabels([{ id: "a1", name: "Quiz", projectName: "P" }, { id: "a2", name: "Quiz", projectName: "P" }, { id: "a3", name: "Quiz", projectName: "Q" }], t);
    expect([...labels.values()]).toEqual(["Quiz（P） a1", "Quiz（P） a2", "Quiz（Q）"]);
  });

  it("opens the settings form with what is stored and, saved untouched, gives exactly that back", () => {
    const agents = [{ id: "a", thresholds: { redThreshold: 1, yellowThreshold: 2 } }, { id: "b", thresholds: null }];
    const form = agentThresholdFormValues(agents, { redThreshold: 3, yellowThreshold: 6 });
    expect(form).toEqual({ a: { custom: true, redThreshold: 1, yellowThreshold: 2 }, b: { custom: false, redThreshold: 3, yellowThreshold: 6 } });
    expect(agentThresholdsInput(agents, form)).toEqual([{ agentId: "a", redThreshold: 1, yellowThreshold: 2 }]);
    // A ticked row whose fields were cleared is not sent; the form's own rules stop that save first.
    expect(agentThresholdsInput(agents, { ...form, b: { custom: true, redThreshold: null, yellowThreshold: 6 } })).toEqual([{ agentId: "a", redThreshold: 1, yellowThreshold: 2 }]);
  });

  it("writes a one-agent workbook that names the agent and whose thresholds it uses", () => {
    const own = new Map([["B", new Set(["private"])]]);
    const counts = addUp([student("A"), student("B")], new Set(), own, [usage("sub-B", "private", 7)]);
    const zh = (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));
    const sheets = (own: boolean) =>
      readXlsx(xlsx(classReportSheets({ className: "C", statsFrom: null, statsTo: null, ...textOnly, agent: { name: "Tutor", projectName: "Lang", own }, rows: reportRows(counts, textOnly, "private"), noAgents: false, exportedAt: "2026-12-13 09:05" }, zh))).sheets;
    const [table, about] = sheets(false);
    const rows = grid(table);
    expect(rows[0]).not.toContain("達標 Agent 數");
    expect(rows[1].slice(0, 4)).toEqual(["A", "Student A", "未指派此 agent", null]);
    expect(rows[2].slice(0, 4)).toEqual(["B", "Student B", "已綁定", 7]);
    expect(grid(about)).toContainEqual(["檢視範圍", "Tutor（Lang）"]);
    expect(grid(about).find((row) => row[0] === "互動警示門檻")?.[1]).toContain("（沿用班級門檻）");
    expect(grid(sheets(true)[1]).find((row) => row[0] === "互動警示門檻")?.[1]).toContain("（此 Agent 自訂）");
  });

  it("shows no table, figures or download on one agent when Logs did not answer", () => {
    for (const status of ["unavailable", "tooLarge", "unconfigured", "rejected"] as const) {
      const html = renderToStaticMarkup(
        <ResultsPanel classId="c" agents={[{ id: "english", name: "English", projectName: "Lang", classWide: true, students: 0, own: false }]} agentId="english" unknownAgent={false} ownThresholds={false}
          status={status} noAgents={false} rows={[]} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
      );
      expect(html, status).not.toContain("<table");
      expect(html, status).not.toContain("/results");
    }
  });

  it("says how many agents have their own thresholds on the overview, and counts those without the agent on one", () => {
    const own = new Map([["B", new Set(["private"])]]);
    const counts = addUp([student("A"), student("B")], new Set(), own, [usage("sub-B", "private", 7)]);
    const agents = [{ id: "private", name: "Tutor", projectName: "Lang", classWide: false, students: 1, own: true }];
    const render = (agentId: string | null) =>
      renderToStaticMarkup(
        <ResultsPanel classId="c" agents={agents} agentId={agentId} unknownAgent={false} ownThresholds={false} status="ok" noAgents={false}
          rows={reportRows(counts, textOnly, agentId)} redThreshold={3} yellowThreshold={6} statsFrom={null} statsTo={null} countedInputs={["text"]} />,
      );
    expect(render(null)).toContain("1 個 Agent 另有自訂門檻");
    // A, not given the agent, has no status there; the card of those without one counts them.
    expect(render("private")).toContain('aria-label="沒有狀態 1 位"');
    expect(render("private")).toContain('aria-label="已達標 1 位"');
    // A has no figures for an agent it was not given, so its row does not open; B's does.
    const row = (id: string) => render("private").match(new RegExp(`<tr[^>]*data-row-key="${id}"[^>]*>[\\s\\S]*?</tr>`))?.[0] ?? "";
    expect(row("A")).toContain("ant-table-row-expand-icon-spaced");
    expect(row("B")).toContain("ant-table-row-expand-icon-collapsed");
    expect(render("private")).toContain("tab=settings#agent-thresholds");
    expect(render(null)).toContain("tab=settings#interaction-settings");
  });
});
