import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyFilters, isRobotEndpoint, runtimeChoice, runtimePatch } from "../src/lib/logs-format";

vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../src/app/(app)/logs/logs-client", () => ({
  useLogsResource: () => ({ data: undefined, loading: false }),
  LogsError: class extends Error {},
}));

const { AgentLine, PlatformTag, RuntimeTag, knownPlatform } = await import("../src/app/(app)/logs/logs-ui");
const { TurnCard } = await import("../src/app/(app)/logs/turn-card");
const { FilterBar } = await import("../src/app/(app)/logs/logs-filters");

const bar = (runtime: string) =>
  renderToStaticMarkup(
    <FilterBar filters={{ ...emptyFilters, runtime }} set={() => {}} reset={() => {}} bad={false} searchPlaceholder="search" />,
  );

describe("runtime tag", () => {
  it("names a physical robot and a web turn differently, each with its own icon and colour", () => {
    const robot = renderToStaticMarkup(<RuntimeTag endpoint="robot" robotSerial="10390NNNB1" robotName="Siang/Aurora" />);
    const web = renderToStaticMarkup(<RuntimeTag endpoint="chat_v2" robotSerial={null} robotName={null} />);
    expect(robot).toContain("實體機器人");
    expect(robot).toContain("anticon-robot");
    expect(robot).toContain("ant-tag-blue");
    expect(robot).toContain("Siang/Aurora");
    expect(web).toContain("網頁");
    expect(web).toContain("anticon-global");
    expect(web).toContain("ant-tag-purple");
    expect(web).not.toContain("實體機器人");
  });

  it("shows nothing when the record carries no endpoint", () => {
    expect(renderToStaticMarkup(<RuntimeTag endpoint={null} robotSerial={null} robotName={null} />)).toBe("");
  });
});

describe("agent platform tag", () => {
  it("names the platform an agent is kept on, and nothing for an unknown one", () => {
    expect(renderToStaticMarkup(<PlatformTag platform="school" />)).toContain("School");
    expect(renderToStaticMarkup(<PlatformTag platform="studio" />)).toContain("Studio");
    // A pmpt_ agent was imported into Studio and is kept there; an older API that still says openai shows nothing.
    expect(renderToStaticMarkup(<PlatformTag platform={"openai" as never} />)).toBe("");
    expect(renderToStaticMarkup(<PlatformTag platform={null} />)).toBe("");
    expect(renderToStaticMarkup(<PlatformTag />)).toBe("");
    expect(renderToStaticMarkup(<PlatformTag platform={"other" as never} />)).toBe("");
    // A name that only the object prototype has is not a platform.
    for (const inherited of ["constructor", "toString", "__proto__"]) {
      expect(knownPlatform(inherited)).toBe(false);
      expect(renderToStaticMarkup(<PlatformTag platform={inherited as never} />)).toBe("");
    }
  });

  it("keeps the name and the tag apart in copied text, and gives each platform its own colour", () => {
    const html = renderToStaticMarkup(<AgentLine agent="小派" platform="studio" />);
    expect(html).toContain("小派 <span");
    const colours = (["studio", "school"] as const).map((p) => renderToStaticMarkup(<PlatformTag platform={p} />));
    expect(new Set(colours).size).toBe(2);
    expect(colours[1]).toContain("ant-tag-green");
  });

  it("shows nothing for a record with neither a name nor a known platform, and the tag alone for an unnamed agent", () => {
    expect(renderToStaticMarkup(<AgentLine agent={null} />)).toBe("");
    expect(renderToStaticMarkup(<AgentLine agent={null} platform={"future" as never} />)).toBe("");
    expect(renderToStaticMarkup(<AgentLine agent="" platform={undefined} pane />)).toBe("");
    const unnamed = renderToStaticMarkup(<AgentLine agent={null} platform="school" where="" />);
    expect(unnamed).toContain("School");
    expect(unnamed).not.toContain("sub");
    // A name the page cannot place a tag for still shows, without an empty tag.
    expect(renderToStaticMarkup(<AgentLine agent="小派" platform={"future" as never} />)).toBe("<span>小派</span>");
  });

  it("cuts a long name in a narrow pane, never the tag", () => {
    const pane = renderToStaticMarkup(<AgentLine pane agent={"很長的名稱".repeat(20)} platform="school" where="Org / Project" />);
    expect(pane).toMatch(/<div class="[^"]*paneAgent[^"]*"><span class="[^"]*paneAgentName[^"]*">很長/);
    // The tag sits outside the span that is cut.
    expect(pane.indexOf("School")).toBeGreaterThan(pane.indexOf("</span>"));
    expect(pane).toContain("Org / Project");
  });

  const turn = (over: object) => ({
    id: "t1", started_at: "2026-12-03T21:58:18.720+08:00", ended_at: null, latency_ms: 10, endpoint: "chat_v2",
    robot_serial: null, robot_name: null, prompt_id: "x", status: "ok", http_status: 200, error_text: null,
    input_text: "hi", output_text: "yo", media: null, conversation: null, conversation_title: null, conversation_seq: null,
    conversation_turns: null, tags: [], control_labels: [], attachments: [], org: null, project: null, agent: null, ...over,
  });
  const card = (over: object) => renderToStaticMarkup(<TurnCard turn={turn(over) as never} />);

  it("shows it on a turn card beside the agent's name, and for an agent no list names", () => {
    const named = card({ agent: "進階功能測試", project: "Advanced PAIA designs", agent_platform: "school" });
    expect(named).toContain("進階功能測試");
    expect(named).toContain("School");
    const unnamed = card({ agent_platform: "school" });
    expect(unnamed).toContain("School");
    expect(card({ agent: "小派", agent_platform: "studio" })).toContain("Studio");
    // An older answer without the field shows no tag.
    expect(card({ agent: "小派" })).not.toMatch(/School|Studio|OpenAI/);
  });
});

describe("runtime switch in the filter bar", () => {
  // antd marks the chosen option's <label> with the "selected" class; everything up to its closing tag is that option.
  const selected = (html: string) => /<label class="ant-segmented-item ant-segmented-item-selected[^"]*">([\s\S]*?)<\/label>/.exec(html)?.[1] ?? "";

  it("offers all, physical robot and web, and marks the one in the address", () => {
    const html = bar("");
    for (const label of ["全部", "實體機器人", "網頁"]) expect(html).toContain(label);
    expect(selected(html)).toContain("全部");
    expect(selected(bar("robot"))).toContain("實體機器人");
    expect(selected(bar("web"))).toContain("網頁");
    expect(selected(bar("web"))).not.toContain("全部");
  });

  it("marks all when the address holds a value that names no runtime", () => {
    for (const value of ["Robot", "garbage", "all"]) expect(selected(bar(value))).toContain("全部");
  });

  it("clears the filter for all, so the address carries no runtime", () => {
    expect(runtimePatch("all")).toEqual({ runtime: "" });
    expect(runtimePatch("robot")).toEqual({ runtime: "robot" });
    expect(runtimePatch("web")).toEqual({ runtime: "web" });
    expect(runtimePatch("anything else")).toEqual({ runtime: "" });
    expect(["", "robot", "web", "nonsense"].map(runtimeChoice)).toEqual(["all", "robot", "web", "all"]);
  });
});

describe("robot rows", () => {
  it("are told by the endpoint alone: robot is a robot, every other endpoint and none is not", () => {
    expect(isRobotEndpoint("robot")).toBe(true);
    for (const endpoint of ["chat_v2", "tablet", "", null, undefined]) expect(isRobotEndpoint(endpoint)).toBe(false);
  });
});

describe("a robot reply in several messages", () => {
  const turn = {
    id: "t1", started_at: "2026-12-21T20:18:47.921+08:00", ended_at: "2026-12-21T20:18:50.489+08:00", latency_ms: 2568, endpoint: "robot",
    robot_serial: null, robot_name: null, prompt_id: null, status: "ok" as const, http_status: null, error_text: null,
    input_text: "hello", output_text: "first\nsecond", input_chars: null, output_chars: null, media: null, conversation: null,
    conversation_title: null, conversation_seq: null, conversation_turns: null, tags: [], control_labels: [], attachments: [],
    org: null, project: null, agent: null,
  };
  const parts = [{ at: "2026-12-21T20:18:50.489+08:00", text: "first" }, { at: "2026-12-21T20:19:19.243+08:00", text: "second" }];
  const note = "機器人連續回覆了";

  it("shows each message once, in its own bubble with its own time", () => {
    const html = renderToStaticMarkup(<TurnCard turn={{ ...turn, output_parts: parts }} />);
    expect(html.match(/助理/g)).toHaveLength(2);
    expect(html).toContain("2026-12-21 20:19:19");
    expect(html.match(/first/g)).toHaveLength(1);
    expect(html.match(/second/g)).toHaveLength(1);
    expect(html).toContain(note);
  });

  it("places touches between the replies by time, also when there is one reply", () => {
    const touch = { at: "2026-12-21T20:19:15.000+08:00", text: "BELLY TOUCHED" };
    const order = (html: string) => html.match(/first|second|BELLY TOUCHED/g);
    const html = renderToStaticMarkup(<TurnCard turn={{ ...turn, output_parts: parts, touches: [touch] }} />);
    expect(order(html)).toEqual(["first", "BELLY TOUCHED", "second"]);
    expect(html).toContain("2026-12-21 20:19:15");
    expect(html).toContain("觸碰依時間排列");
    expect(html).not.toContain(note);
    const single = renderToStaticMarkup(<TurnCard turn={{ ...turn, output_text: "first", touches: [{ ...touch, at: "2026-12-21T20:18:49.000+08:00" }] }} />);
    expect(order(single)).toEqual(["BELLY TOUCHED", "first"]);
  });

  it("shows the joined text when there are no parts, as from a Logs API that does not send them", () => {
    for (const output_parts of [undefined, null, parts.slice(0, 1)]) {
      const html = renderToStaticMarkup(<TurnCard turn={{ ...turn, output_parts }} />);
      expect(html.match(/助理/g)).toHaveLength(1);
      expect(html).toContain("first\nsecond");
      expect(html).not.toContain(note);
    }
  });
});
