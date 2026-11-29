import { describe, expect, it } from "vitest";
import { leaveTarget, type ClickedLink } from "../src/lib/leave-guard";

const here = { origin: "https://studio.test", href: "https://studio.test/agents/agt_1?v=2" };
const click = (over: Partial<ClickedLink> = {}): ClickedLink => ({
  href: "/",
  target: null,
  download: false,
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  ...over,
});

describe("leaveTarget", () => {
  it("names the path, query and hash of a link to another page of the app", () => {
    expect(leaveTarget(click({ href: "/" }), here)).toBe("/");
    expect(leaveTarget(click({ href: "/logs?prompt=agt_1#top" }), here)).toBe("/logs?prompt=agt_1#top");
    expect(leaveTarget(click({ href: "https://studio.test/admin" }), here)).toBe("/admin");
    expect(leaveTarget(click({ href: "?v=3" }), here)).toBe("/agents/agt_1?v=3");
  });

  it("lets through a click that stays on the page or opens elsewhere", () => {
    expect(leaveTarget(click({ href: "#instructions" }), here)).toBeNull();
    expect(leaveTarget(click({ href: "/agents/agt_1?v=2" }), here)).toBeNull();
    expect(leaveTarget(click({ href: "https://elsewhere.test/" }), here)).toBeNull();
    expect(leaveTarget(click({ href: null }), here)).toBeNull();
    expect(leaveTarget(click({ href: "mailto:a@b.test" }), here)).toBeNull();
    expect(leaveTarget(click({ href: "/", target: "_blank" }), here)).toBeNull();
    expect(leaveTarget(click({ href: "/file.csv", download: true }), here)).toBeNull();
  });

  it("lets through modified and non-primary clicks, which open another tab or a menu", () => {
    for (const over of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { button: 2 }]) {
      expect(leaveTarget(click(over), here)).toBeNull();
    }
    expect(leaveTarget(click({ target: "_self" }), here)).toBe("/");
  });
});
