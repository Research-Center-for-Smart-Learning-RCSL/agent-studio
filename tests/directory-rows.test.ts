import { describe, expect, it } from "vitest";
import { directoryRows } from "../src/lib/directory-rows";

describe("directoryRows", () => {
  const organizations = [{ id: "org-a", name: "AUECE_Asia_University_Early_Childhood_Education" }, { id: "org-b", name: "Empty Lab" }];

  it("uses the field names of the RCSL summary list", () => {
    const rows = directoryRows(organizations, [{ id: "proj_1", name: "115-1 AI教學代理人結合機器人教學應用工作坊", organizationId: "org-a" }]);
    expect(rows[0]).toEqual({
      organization_title: "AUECE_Asia_University_Early_Childhood_Education",
      organization_id: "org-a",
      projects: [{ project_title: "115-1 AI教學代理人結合機器人教學應用工作坊", project_id: "proj_1" }],
    });
  });

  it("leaves out an organization without projects", () => {
    const rows = directoryRows(organizations, [{ id: "proj_1", name: "A", organizationId: "org-a" }]);
    expect(rows.map((row) => row.organization_id)).toEqual(["org-a"]);
    expect(directoryRows(organizations, [])).toEqual([]);
  });

  it("keeps the order it is given, per organization", () => {
    const rows = directoryRows(organizations, [
      { id: "proj_2", name: "B", organizationId: "org-a" },
      { id: "proj_3", name: "Other", organizationId: "org-b" },
      { id: "proj_1", name: "A", organizationId: "org-a" },
    ]);
    expect(rows[0].projects.map((p) => p.project_id)).toEqual(["proj_2", "proj_1"]);
    expect(rows[1].projects.map((p) => p.project_id)).toEqual(["proj_3"]);
  });

  it("leaves out a project whose organization is not listed", () => {
    expect(directoryRows(organizations, [{ id: "proj_x", name: "Orphan", organizationId: "org-missing" }]).flatMap((o) => o.projects)).toEqual([]);
  });
});
