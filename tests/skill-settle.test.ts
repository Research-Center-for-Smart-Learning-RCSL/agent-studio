import { describe, expect, it } from "vitest";
import { confirmSkill, forgetLatest, settleSkill } from "../src/lib/skill-settle";

const read = (id: string, defaultVersion: string, latestVersion: string) => ({ id, name: "n", defaultVersion, latestVersion });

describe("settling a skill read after a change", () => {
  it("keeps the confirmed versions when the read still returns the old ones", () => {
    confirmSkill("a", { defaultVersion: "7", latestVersion: "7" }, 1000);
    expect(settleSkill(read("a", "6", "6"), 2000)).toEqual(read("a", "7", "7"));
    expect(settleSkill(read("other", "6", "6"), 2000)).toEqual(read("other", "6", "6"));
  });

  it("trusts the read again after a minute, so a later change by someone else shows", () => {
    confirmSkill("b", { defaultVersion: "7", latestVersion: "7" }, 1000);
    expect(settleSkill(read("b", "5", "6"), 61_000)).toEqual(read("b", "5", "6"));
  });

  it("does not move the latest version back when the read is ahead", () => {
    confirmSkill("c", { latestVersion: "9" }, 1000);
    expect(settleSkill(read("c", "1", "10"), 2000)).toEqual(read("c", "1", "10"));
  });

  it("combines an upload with a default set after it", () => {
    confirmSkill("d", { latestVersion: "3" }, 1000);
    confirmSkill("d", { defaultVersion: "2" }, 2000);
    expect(settleSkill(read("d", "1", "2"), 3000)).toEqual(read("d", "2", "3"));
  });

  it("takes the latest version from the read once a version was deleted", () => {
    confirmSkill("e", { defaultVersion: "2", latestVersion: "3" }, 1000);
    forgetLatest("e");
    expect(settleSkill(read("e", "1", "2"), 2000)).toEqual(read("e", "2", "2"));
  });
});
