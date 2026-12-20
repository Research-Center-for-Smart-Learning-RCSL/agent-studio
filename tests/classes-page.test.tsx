import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/app/(app)/classes/new-class-button", () => ({ NewClassButton: () => <button>new</button> }));
let signedIn: { email: string; isAdmin: boolean; isMember: boolean };
vi.mock("../src/lib/authz", () => ({ requireUser: async () => signedIn }));
vi.mock("../src/lib/i18n-server", () => ({ getTranslator: async () => (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)])) }));
vi.mock("../src/app/(app)/classes/[id]/roster-panel", () => ({
  RosterPanel: ({ classId, students, archived, studentAgents, assignable }: { classId: string; students: unknown[]; archived: boolean; studentAgents: { agentId: string }[]; assignable: { id: string }[] }) => (
    <div data-roster={classId} data-archived={String(archived)} data-own={studentAgents.map((a) => a.agentId).join(",")} data-pick={assignable.map((a) => a.id).join(",")}>{students.length}</div>
  ),
}));
vi.mock("../src/app/(app)/classes/[id]/settings-panel", () => ({
  SettingsPanel: ({ classId, classCode, archived, settings, agents, me, teachers }: { classId: string; classCode: string; archived: boolean; settings: { redThreshold: number; name: string }; agents: { id: string; thresholds: unknown }[]; me: string; teachers: { email: string }[] }) => (
    <div data-settings={classId} data-agent-thresholds={JSON.stringify(agents.map((a) => [a.id, a.thresholds]))} data-code={classCode} data-archived={String(archived)} data-me={me} data-teachers={teachers.map((t) => t.email).join(",")}>{settings.name}/{settings.redThreshold}</div>
  ),
}));
vi.mock("../src/app/(app)/classes/[id]/results-panel", () => ({
  ResultsPanel: ({ classId, agents, agentId, matrix, unknownAgent, ownThresholds, status, noAgents, rows, redThreshold, yellowThreshold, statsFrom, statsTo, countedInputs }: { classId: string; agents: { id: string }[]; agentId: string | null; matrix: { rows: { rosterId: string; cells: Record<string, { effective: number; light: string } | null> }[]; attainment: Record<string, { met: number; of: number }> } | null; unknownAgent: boolean; ownThresholds: boolean; status: string; noAgents: boolean; rows: { rosterId: string; effective: number; light: string | null }[]; redThreshold: number; yellowThreshold: number; statsFrom: string | null; statsTo: string | null; countedInputs: string[] }) => (
    <div data-class={classId} data-matrix={matrix ? `${matrix.rows.map((r) => `${r.rosterId}:${Object.entries(r.cells).map(([id, c]) => `${id}=${c ? `${c.effective}${c.light}` : "x"}`).join("+")}`).join(",")}|${Object.entries(matrix.attainment).map(([id, a]) => `${id}=${a.met}/${a.of}`).join("+")}` : "none"} data-scope={`${agents.map((a) => a.id).join("+")}/${agentId}/${unknownAgent}/${ownThresholds}`} data-results={`${status}/${noAgents}/${redThreshold}/${yellowThreshold}/${statsFrom}/${statsTo}/${countedInputs.join("+")}`} data-rows={rows.map((r) => `${r.rosterId}:${r.effective}:${r.light}`).join(",")} />
  ),
}));
const getClassUsage = vi.fn();
vi.mock("../src/lib/class-usage", () => ({ getClassUsage: (...args: unknown[]) => getClassUsage(...args) }));
const listRoster = vi.fn();
vi.mock("../src/lib/roster", () => ({ listRoster: (...args: unknown[]) => listRoster(...args) }));
vi.mock("../src/app/(app)/classes/[id]/agents-panel", () => ({
  AgentsPanel: ({ classId, archived, assigned, assignable }: { classId: string; archived: boolean; assigned: { id: string }[]; assignable: { id: string }[] }) => (
    <div data-agents={classId} data-archived={String(archived)} data-assigned={assigned.map((a) => a.id).join(",")} data-assignable={assignable.map((a) => a.id).join(",")} />
  ),
}));
const listStudentAgents = vi.fn();
vi.mock("../src/lib/class-student-agents", () => ({ listStudentAgents: (...args: unknown[]) => listStudentAgents(...args) }));
const listAssignedAgents = vi.fn();
const listAssignableAgents = vi.fn();
vi.mock("../src/lib/class-agents", () => ({
  listAssignedAgents: (...args: unknown[]) => listAssignedAgents(...args),
  listAssignableAgents: (...args: unknown[]) => listAssignableAgents(...args),
}));
const listStatsAgents = vi.fn();
vi.mock("../src/lib/class-stats-agents", () => ({ listStatsAgents: (...args: unknown[]) => listStatsAgents(...args) }));
const listTeachers = vi.fn();
vi.mock("../src/lib/class-teachers", () => ({ listTeachers: (...args: unknown[]) => listTeachers(...args) }));
const listClasses = vi.fn();
const getClass = vi.fn();
vi.mock("../src/lib/classes", () => ({ listClasses: (...args: unknown[]) => listClasses(...args), getClass: (...args: unknown[]) => getClass(...args) }));

const { default: ClassesPage } = await import("../src/app/(app)/classes/page");
const { default: ClassPage } = await import("../src/app/(app)/classes/[id]/page");

const row = {
  id: "11111111-1111-1111-1111-111111111111", name: "Section A", classCode: "ABC234", createdAt: new Date(), archivedAt: null as Date | null, students: 12, bound: 8,
  redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text"],
};
let archivedRows: unknown[];
const render = async (searchParams: Record<string, string> = {}) => renderToStaticMarkup(await ClassesPage({ searchParams: Promise.resolve(searchParams) } as never));
const notFound = { digest: expect.stringContaining("404") };

beforeEach(() => {
  signedIn = { email: "t@example.test", isAdmin: false, isMember: true };
  archivedRows = [];
  listClasses.mockReset().mockImplementation(async (_viewer: unknown, _scope: string, state?: string) => (state === "archived" ? archivedRows : [row]));
  getClass.mockReset().mockResolvedValue(row);
  listStudentAgents.mockReset().mockResolvedValue([{ rosterId: "r1", agentId: "agt_9", name: "Nine", problem: null }]);
  listAssignedAgents.mockReset().mockResolvedValue([{ id: "agt_1" }]);
  listAssignableAgents.mockReset().mockResolvedValue([{ id: "agt_2" }, { id: "agt_3" }]);
  listTeachers.mockReset().mockResolvedValue([{ email: "t@example.test", name: "T", addedAt: new Date() }, { email: "u@example.test", name: null, addedAt: new Date() }]);
  getClassUsage.mockReset().mockResolvedValue({ status: "ok", noAgents: false, students: [] });
  listStatsAgents.mockReset().mockResolvedValue([]);
  listRoster.mockReset().mockResolvedValue([{ id: "s1", studentNo: "1", name: "A", bound: false }]);
});

describe("classes page", () => {
  it("is not found for an account nobody has added anywhere, and does not read any class", async () => {
    signedIn = { email: "student@example.test", isAdmin: false, isMember: false };
    await expect(render()).rejects.toMatchObject(notFound);
    expect(listClasses).not.toHaveBeenCalled();
  });

  it("lists each class as a link with its student counts and its code", async () => {
    const html = await render();
    expect(html).toContain(`href="/classes/${row.id}"`);
    expect(html).toContain("Section A");
    expect(html).toContain("12 位學生，已綁定 8 位");
    expect(html).toContain("ABC234");
  });

  it("offers a teacher no choice of scope, and ignores a request for all classes", async () => {
    const html = await render({ all: "1" });
    expect(html).not.toContain("全部班級");
    expect(listClasses).toHaveBeenCalledWith(signedIn, "mine");
  });

  it("lets an administrator switch between their own and all classes", async () => {
    signedIn = { email: "a@example.test", isAdmin: true, isMember: false };
    expect(await render()).toMatch(/aria-current="page"[^>]*>我的班級/);
    expect(listClasses).toHaveBeenCalledWith(signedIn, "mine");
    listClasses.mockClear();
    expect(await render({ all: "1" })).toMatch(/aria-current="page"[^>]*>全部班級/);
    expect(listClasses).toHaveBeenCalledWith(signedIn, "all");
    expect(listClasses).not.toHaveBeenCalledWith(signedIn, "mine");
  });

  it("says so when there are no classes, differently for a teacher and for all classes", async () => {
    listClasses.mockImplementation(async () => []);
    expect(await render()).toContain("你還沒有班級");
    signedIn = { email: "a@example.test", isAdmin: true, isMember: true };
    expect(await render({ all: "1" })).toContain("還沒有任何班級");
  });
});

describe("archived classes on the list", () => {
  it("are not shown when there are none", async () => {
    expect(await render()).not.toContain("已封存的班級");
  });

  it("sit in a closed section below the list, each linking to the settings tab where it can be restored", async () => {
    archivedRows = [{ ...row, id: "22222222-2222-2222-2222-222222222222", name: "Old class", archivedAt: new Date() }];
    const html = await render();
    expect(html).toContain("已封存的班級（1）");
    expect(html).toContain('href="/classes/22222222-2222-2222-2222-222222222222?tab=settings"');
    expect(html).toContain("Old class");
    expect(html).toMatch(/<details[^>]*>/);
    expect(html).not.toMatch(/<details[^>]*\sopen/);
    // The active list comes first and does not include the archived one.
    expect(html.indexOf(`href="/classes/${row.id}"`)).toBeLessThan(html.indexOf("已封存的班級"));
  });

  it("are looked up for the same scope as the active list", async () => {
    signedIn = { email: "a@example.test", isAdmin: true, isMember: false };
    await render({ all: "1" });
    expect(listClasses).toHaveBeenCalledWith(signedIn, "all", "archived");
  });
});

describe("class page", () => {
  const open = async (id = row.id, searchParams: Record<string, string> = {}) =>
    renderToStaticMarkup(await ClassPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve(searchParams) } as never));

  it("shows the name, the code and the counts", async () => {
    const html = await open();
    expect(html).toContain("Section A");
    expect(html).toContain("ABC234");
    expect(html).toContain("12 位學生，已綁定 8 位");
  });

  it("hands the roster of this class to the roster panel", async () => {
    const html = await open();
    expect(listRoster).toHaveBeenCalledWith(signedIn, row.id);
    expect(html).toContain(`data-roster="${row.id}" data-archived="false"`);
    expect(html).toMatch(/>1<\/div>/);
  });

  it("is not found when the person may not see the class, the same as when it does not exist", async () => {
    getClass.mockResolvedValue(null);
    await expect(open()).rejects.toMatchObject(notFound);
  });

  it("is not found for an account nobody has added anywhere, without looking the class up", async () => {
    signedIn = { email: "student@example.test", isAdmin: false, isMember: false };
    await expect(open()).rejects.toMatchObject(notFound);
    expect(getClass).not.toHaveBeenCalled();
    expect(listRoster).not.toHaveBeenCalled();
  });

  it("opens on the roster, and takes an unknown tab for the roster", async () => {
    for (const tab of [undefined, "nonsense", "result", "RESULTS"]) {
      listRoster.mockClear();
      const html = await open(row.id, tab ? { tab } : {});
      expect(html).toContain("data-roster=");
      expect(html).not.toContain("data-settings=");
      expect(html).not.toContain("data-results=");
      expect(listRoster).toHaveBeenCalledTimes(1);
    }
  });

  const student = (rosterId: string, state: string, text: number, nextButton = 0, byAgent: Record<string, number> = {}) => ({
    rosterId, studentNo: rosterId, name: rosterId, state, byKind: { text, next_button: nextButton, touch: 0, attachment: 0 }, conversations: 1, lastUsed: null,
    byAgent: Object.fromEntries(Object.entries(byAgent).map(([id, n]) => [id, { byKind: { text: n, next_button: 0, touch: 0, attachment: 0 }, conversations: 1, lastUsed: null }])),
  });
  const statsAgent = (id: string, thresholds: { redThreshold: number; yellowThreshold: number } | null = null) => ({ id, name: id, projectName: "P", classWide: true, students: 0, thresholds });

  it("narrows the results to the agent the address names, with that agent's own thresholds", async () => {
    listStatsAgents.mockResolvedValue([statsAgent("agt_1", { redThreshold: 1, yellowThreshold: 4 }), statsAgent("agt_2")]);
    getClassUsage.mockResolvedValue({ status: "ok", noAgents: false, students: [student("a", "ready", 10, 0, { agt_1: 3, agt_2: 7 }), student("b", "ready", 2, 0, { agt_2: 2 })] });
    const own = await open(row.id, { tab: "results", agent: "agt_1" });
    expect(listStatsAgents).toHaveBeenCalledWith(signedIn, row.id);
    expect(own).toContain('data-scope="agt_1+agt_2/agt_1/false/true"');
    expect(own).toContain('data-results="ok/false/1/4/');
    expect(own).toContain('data-rows="a:3:yellow,b:0:null"');
    const inherited = await open(row.id, { tab: "results", agent: "agt_2" });
    expect(inherited).toContain('data-scope="agt_1+agt_2/agt_2/false/false"');
    expect(inherited).toContain('data-results="ok/false/3/6/');
    expect(inherited).toContain('data-rows="a:7:green,b:2:red"');
  });

  it("compares every agent on ?view=matrix, each with its own thresholds, and ignores an agent named beside it", async () => {
    listStatsAgents.mockResolvedValue([statsAgent("agt_1", { redThreshold: 1, yellowThreshold: 4 }), statsAgent("agt_2")]);
    getClassUsage.mockResolvedValue({ status: "ok", noAgents: false, students: [student("a", "ready", 9, 0, { agt_1: 2, agt_2: 7 }), student("b", "ready", 2, 0, { agt_2: 2 })] });
    const html = await open(row.id, { tab: "results", view: "matrix", agent: "agt_1" });
    // a's 2 with agt_1 is yellow only by agt_1's own thresholds (1/4); the class's (3/6) would make it red.
    expect(html).toContain('data-matrix="a:agt_1=2yellow+agt_2=7green,b:agt_1=x+agt_2=2red|agt_1=0/1+agt_2=1/2"');
    expect(html).toContain('data-scope="agt_1+agt_2/null/false/false"');
    expect(await open(row.id, { tab: "results" })).toContain('data-matrix="none"');
  });

  it("shows the overview for a comparison with no agent to compare", async () => {
    listStatsAgents.mockResolvedValue([]);
    getClassUsage.mockResolvedValue({ status: "ok", noAgents: true, students: [] });
    expect(await open(row.id, { tab: "results", view: "matrix" })).toContain('data-matrix="none"');
  });

  it("gives the comparison no rows when Logs did not answer", async () => {
    listStatsAgents.mockResolvedValue([statsAgent("agt_1")]);
    getClassUsage.mockResolvedValue({ status: "unavailable" });
    expect(await open(row.id, { tab: "results", view: "matrix" })).toContain('data-matrix="|"');
  });

  it("shows the overview, and says so, for an agent the class's statistics do not cover", async () => {
    listStatsAgents.mockResolvedValue([statsAgent("agt_1")]);
    getClassUsage.mockResolvedValue({ status: "ok", noAgents: false, students: [student("a", "ready", 10, 0, { agt_1: 10 })] });
    const html = await open(row.id, { tab: "results", agent: "agt_other" });
    expect(html).toContain('data-scope="agt_1/null/true/false"');
    expect(html).toContain('data-rows="a:10:green"');
    expect(await open(row.id, { tab: "results", agent: "" })).toContain('data-scope="agt_1/null/false/false"');
  });

  it("gives the settings tab the agents with their own thresholds, and reads them on no other tab but the results", async () => {
    listStatsAgents.mockResolvedValue([statsAgent("agt_1", { redThreshold: 1, yellowThreshold: 4 }), statsAgent("agt_2")]);
    expect(await open(row.id, { tab: "settings" })).toContain(`data-agent-thresholds="${JSON.stringify([["agt_1", { redThreshold: 1, yellowThreshold: 4 }], ["agt_2", null]]).replace(/"/g, "&quot;")}"`);
    listStatsAgents.mockClear();
    for (const tab of [undefined, "agents"]) await open(row.id, tab ? { tab } : {});
    expect(listStatsAgents).not.toHaveBeenCalled();
  });

  it("shows the results of this class on the results tab, worked out with its own thresholds and counted inputs, and reads nothing else for it", async () => {
    getClass.mockResolvedValue({ ...row, redThreshold: 2, yellowThreshold: 9, statsFrom: "2026-09-01", statsTo: null, countedInputs: ["text", "touch"] });
    getClassUsage.mockResolvedValue({ status: "ok", noAgents: false, students: [student("a", "ready", 1, 50), student("b", "ready", 5), student("c", "ready", 9), student("d", "unbound", 0)] });
    const html = await open(row.id, { tab: "results" });
    expect(getClassUsage).toHaveBeenCalledWith(signedIn, row.id);
    expect(html).toContain(`data-class="${row.id}"`);
    expect(html).toContain('data-results="ok/false/2/9/2026-09-01/null/text+touch"');
    // The Next button is not counted by this class, so student a's 50 presses are not in the light.
    expect(html).toContain('data-rows="a:1:red,b:5:yellow,c:9:green,d:0:null"');
    expect(html).not.toContain("data-roster=");
    expect(html).not.toContain("data-settings=");
    expect(listRoster).not.toHaveBeenCalled();
    expect(listAssignedAgents).not.toHaveBeenCalled();
    expect(listAssignableAgents).not.toHaveBeenCalled();
    expect(listTeachers).not.toHaveBeenCalled();
  });

  it("passes a reason and no rows when Logs cannot be read, and says when nothing has been assigned", async () => {
    for (const status of ["unconfigured", "unavailable", "tooLarge"]) {
      getClassUsage.mockResolvedValue({ status });
      const html = await open(row.id, { tab: "results" });
      expect(html).toContain(`data-results="${status}/false/`);
      expect(html).toContain('data-rows=""');
    }
    getClassUsage.mockResolvedValue({ status: "ok", noAgents: true, students: [student("a", "ready", 0)] });
    expect(await open(row.id, { tab: "results" })).toContain('data-results="ok/true/');
  });

  it("is a 404 when the person no longer teaches the class by the time the results are read", async () => {
    getClassUsage.mockResolvedValue(null);
    await expect(open(row.id, { tab: "results" })).rejects.toMatchObject(notFound);
  });

  it("asks Logs for nothing on the other tabs", async () => {
    for (const tab of [undefined, "agents", "settings"]) await open(row.id, tab ? { tab } : {});
    expect(getClassUsage).not.toHaveBeenCalled();
  });

  it("lists the results tab between the agents and the settings", async () => {
    const html = await open();
    const at = (label: string) => html.indexOf(`>${label}<`);
    expect(at("Agent 指派")).toBeGreaterThan(-1);
    expect(at("Agent 指派")).toBeLessThan(at("互動統計"));
    expect(at("互動統計")).toBeLessThan(at("班級設定"));
    expect(html).toContain(`href="/classes/${row.id}?tab=results"`);
  });

  it("shows the settings of this class on the settings tab, and does not read the roster for it", async () => {
    const html = await open(row.id, { tab: "settings" });
    expect(html).not.toContain("data-results=");
    expect(html).toContain(`data-settings="${row.id}"`);
    expect(html).toContain('data-code="ABC234"');
    expect(html).toContain("Section A/3");
    expect(html).not.toContain("data-roster=");
    expect(listRoster).not.toHaveBeenCalled();
  });

  it("gives the settings tab the teachers of this class and who is looking, and reads them only there", async () => {
    const html = await open(row.id, { tab: "settings" });
    expect(listTeachers).toHaveBeenCalledWith(signedIn, row.id);
    expect(html).toContain('data-me="t@example.test"');
    expect(html).toContain('data-teachers="t@example.test,u@example.test"');
    listTeachers.mockClear();
    await open();
    expect(listTeachers).not.toHaveBeenCalled();
  });

  it("shows the agents of this class and what can be added on the agents tab, and reads nothing for the other tabs", async () => {
    const html = await open(row.id, { tab: "agents" });
    expect(listAssignedAgents).toHaveBeenCalledWith(signedIn, row.id);
    expect(listAssignableAgents).toHaveBeenCalledWith(signedIn, row.id);
    expect(html).toContain(`data-agents="${row.id}"`);
    expect(html).not.toContain("data-results=");
    expect(html).toContain('data-assigned="agt_1"');
    expect(html).toContain('data-assignable="agt_2,agt_3"');
    expect(listRoster).not.toHaveBeenCalled();
    listAssignedAgents.mockClear();
    listAssignableAgents.mockClear();
    // The roster lists agents too, for giving them to single students, but not the class's own.
    await open();
    expect(listAssignedAgents).not.toHaveBeenCalled();
    listAssignableAgents.mockClear();
    await open(row.id, { tab: "settings" });
    expect(listAssignedAgents).not.toHaveBeenCalled();
    expect(listAssignableAgents).not.toHaveBeenCalled();
  });

  it("gives the roster the agents of single students and what can be given to them, and offers nothing on an archived class", async () => {
    let html = await open();
    expect(listStudentAgents).toHaveBeenCalledWith(signedIn, row.id);
    expect(html).toContain('data-own="agt_9"');
    expect(html).toContain('data-pick="agt_2,agt_3"');
    getClass.mockResolvedValue({ ...row, archivedAt: new Date() });
    listAssignableAgents.mockClear();
    html = await open();
    // What was given stays visible; nothing new can be given, so nothing is looked up.
    expect(html).toContain('data-own="agt_9"');
    expect(html).toContain('data-pick=""');
    expect(listAssignableAgents).not.toHaveBeenCalled();
  });

  it("offers nothing to add on an archived class, and does not look it up", async () => {
    getClass.mockResolvedValue({ ...row, archivedAt: new Date() });
    const html = await open(row.id, { tab: "agents" });
    expect(html).toContain('data-archived="true"');
    expect(html).toContain('data-assignable=""');
    expect(listAssignableAgents).not.toHaveBeenCalled();
  });

  it("links the tabs by address and marks the open one", async () => {
    const roster = await open();
    expect(roster).toContain(`href="/classes/${row.id}"`);
    expect(roster).toContain(`href="/classes/${row.id}?tab=agents"`);
    expect(roster).toContain(`href="/classes/${row.id}?tab=settings"`);
    expect(roster).toMatch(/aria-current="page"[^>]*>名單/);
    expect(await open(row.id, { tab: "settings" })).toMatch(/aria-current="page"[^>]*>班級設定/);
  });

  it("says a class is archived and tells both panels, so neither offers a change", async () => {
    getClass.mockResolvedValue({ ...row, archivedAt: new Date() });
    const roster = await open();
    expect(roster).toContain("這個班級已封存");
    expect(roster).toContain('data-archived="true"');
    expect(await open(row.id, { tab: "settings" })).toContain('data-archived="true"');
    getClass.mockResolvedValue(row);
    const active = await open();
    expect(active).not.toContain("這個班級已封存");
    expect(active).toContain('data-archived="false"');
  });
});
