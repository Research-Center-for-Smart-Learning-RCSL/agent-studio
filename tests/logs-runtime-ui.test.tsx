import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { emptyFilters, isRobotEndpoint, runtimeChoice, runtimePatch } from "../src/lib/logs-format";

vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../src/app/(app)/logs/logs-client", () => ({
  useLogsResource: () => ({ data: undefined, loading: false }),
  LogsError: class extends Error {},
}));

const { RuntimeTag } = await import("../src/app/(app)/logs/logs-ui");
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
