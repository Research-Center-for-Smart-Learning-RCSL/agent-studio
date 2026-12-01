import { describe, expect, it } from "vitest";
import { guardAllows, skillsOnlyUsedBy, type SkillReferences } from "../src/lib/skill-cleanup";

const user = (agentId: string, archived = false) => ({ agentId, name: agentId, archived });
const references: SkillReferences = new Map([
  ["skill_mine", [user("agt_me")]],
  ["skill_shared", [user("agt_me"), user("agt_other")]],
  ["skill_archived_owner", [user("agt_me"), user("agt_old", true)]],
  ["skill_theirs", [user("agt_other")]],
]);

describe("skillsOnlyUsedBy", () => {
  it("offers only skills nobody else attaches, archived agents included as users", () => {
    expect(skillsOnlyUsedBy(references, "agt_me")).toEqual(["skill_mine"]);
    expect(skillsOnlyUsedBy(references, "agt_other")).toEqual(["skill_theirs"]);
    expect(skillsOnlyUsedBy(references, "agt_nobody")).toEqual([]);
  });
});

describe("guardAllows", () => {
  it("allows deleting an unreferenced skill under either guard", () => {
    expect(guardAllows("unused", references, "skill_free", "agt_me")).toBe(true);
    expect(guardAllows("exclusive", references, "skill_free", "agt_me")).toBe(true);
  });

  it("lets the exclusive guard through only for the agent's own skills", () => {
    expect(guardAllows("exclusive", references, "skill_mine", "agt_me")).toBe(true);
    expect(guardAllows("exclusive", references, "skill_shared", "agt_me")).toBe(false);
    expect(guardAllows("exclusive", references, "skill_archived_owner", "agt_me")).toBe(false);
    expect(guardAllows("exclusive", references, "skill_theirs", "agt_me")).toBe(false);
  });

  it("refuses any referenced skill under the unused guard, even the agent's own", () => {
    expect(guardAllows("unused", references, "skill_mine", "agt_me")).toBe(false);
    expect(guardAllows("unused", references, "skill_theirs", "agt_me")).toBe(false);
  });
});
