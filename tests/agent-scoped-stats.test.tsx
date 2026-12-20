import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { reportRows, type ReportSettings } from "../src/lib/class-report";
import { reportFileName } from "../src/lib/class-report-sheet";
import { agentThresholdsInput, classSettingsSchema } from "../src/lib/class-settings-input";
import { addUp, type UsageItem } from "../src/lib/class-usage-rules";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { ResultsPanel, matchesStudent, resultsHref } = await import("../src/app/(app)/classes/[id]/results-panel");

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
  const agents = [{ id: "english", name: "English", projectName: "Lang", classWide: true, students: 0 }, { id: "private", name: "Tutor", projectName: "Lang", classWide: false, students: 2 }];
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
    expect(render(null)).toContain("達標 Agent");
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
