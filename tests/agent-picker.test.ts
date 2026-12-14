import { describe, expect, it } from "vitest";
import { pickerView, type AgentRow } from "../src/app/(app)/classes/[id]/agent-groups";

const agent = (id: string, organizationId: string, projectId: string): AgentRow => ({ id, name: `Agent ${id}`, organizationId, organizationName: `Org ${organizationId}`, projectId, projectName: `Project ${projectId}` });
const agents = [agent("a1", "o1", "p1"), agent("a2", "o1", "p1"), agent("a3", "o1", "p2"), agent("a4", "o2", "p3")];

describe("the organization, project and agent pickers", () => {
  it("offers every organization first and nothing below until one is chosen", () => {
    const view = pickerView(agents);
    expect(view.organizations.map((o) => o.id)).toEqual(["o1", "o2"]);
    expect(view).toMatchObject({ organizationId: undefined, projects: [], projectId: undefined, agents: [] });
  });

  it("offers only the projects of the chosen organization, and only the agents of the chosen project", () => {
    expect(pickerView(agents, "o1").projects.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(pickerView(agents, "o1", "p1").agents.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(pickerView(agents, "o1", "p2").agents.map((a) => a.id)).toEqual(["a3"]);
  });

  it("chooses a level that has a single option, down the whole way", () => {
    const view = pickerView([agent("a4", "o2", "p3")]);
    expect(view).toMatchObject({ organizationId: "o2", projectId: "p3", agents: [{ id: "a4" }] });
    expect(pickerView(agents, "o2")).toMatchObject({ projectId: "p3", agents: [{ id: "a4" }] });
  });

  it("falls back when the chosen project no longer has agents, and never offers a project of another organization", () => {
    expect(pickerView(agents, "o2", "p1")).toMatchObject({ organizationId: "o2", projectId: "p3" });
    expect(pickerView(agents.filter((a) => a.id !== "a3"), "o1", "p2")).toMatchObject({ organizationId: "o1", projectId: "p1" });
  });

  it("is empty when there is nothing to assign", () => {
    expect(pickerView([])).toEqual({ organizations: [], organizationId: undefined, projects: [], projectId: undefined, agents: [] });
  });

  it("tells apart two organizations or projects that share a name", () => {
    const same = [{ ...agent("x", "o1", "p1"), organizationName: "Same" }, { ...agent("y", "o2", "p2"), organizationName: "Same" }];
    expect(pickerView(same).organizations.map((o) => o.id)).toEqual(["o1", "o2"]);
  });
});
