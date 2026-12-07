import { describe, expect, it } from "vitest";
import { parseAddKeyInput } from "../src/lib/add-key-input";

const KEY = "sk-proj-aaaaaaaaaaaaaaaa11111";
const message = (input: unknown) => {
  try {
    parseAddKeyInput(input);
  } catch (error) {
    return (error as { issues?: { message: string }[] }).issues?.map((issue) => issue.message).join("|") ?? String(error);
  }
  return null;
};

describe("where an added key is said to go", () => {
  it("accepts an existing project", () => {
    expect(parseAddKeyInput({ key: KEY, projectId: "proj_a1" })).toEqual({ key: KEY, target: { projectId: "proj_a1" } });
  });

  it("accepts a new project in an organization", () => {
    expect(parseAddKeyInput({ key: KEY, organizationId: "org-a", projectName: " Brand New " })).toEqual({ key: KEY, target: { organizationId: "org-a", projectName: "Brand New" } });
  });

  it("accepts a new organization with its first project, trimming what was typed", () => {
    expect(parseAddKeyInput({ key: ` ${KEY} `, newOrganization: { id: " org-Fresh1 ", name: " Fresh Lab " }, projectName: " First " })).toEqual({
      key: KEY,
      target: { newOrganization: { id: "org-Fresh1", name: "Fresh Lab" }, projectName: "First" },
    });
  });

  it("refuses every other combination, with the same message", () => {
    const combos: Record<string, unknown>[] = [
      {},
      { projectId: "p", organizationId: "org-a" },
      { projectId: "p", projectName: "N" },
      { organizationId: "org-a" },
      { projectName: "N" },
      { projectId: "p", newOrganization: { id: "org-x", name: "X" } },
      { projectId: "p", newOrganization: { id: "org-x", name: "X" }, projectName: "N" },
      { organizationId: "org-a", newOrganization: { id: "org-x", name: "X" }, projectName: "N" },
      { newOrganization: { id: "org-x", name: "X" } },
    ];
    for (const combo of combos) expect(message({ key: KEY, ...combo }), JSON.stringify(combo)).toBe("請選擇專案、選擇組織並輸入新專案名稱，或輸入新組織與新專案名稱");
  });

  it("refuses an organization identifier that does not look like one with a fixed message that never quotes it", () => {
    for (const id of ["", "org-", "ORG-1", "org_1", "org-a b", "org-a/b", "1org-a", "proj_1"]) {
      expect(message({ key: KEY, newOrganization: { id, name: "X" }, projectName: "N" }), id).toBe("組織 ID 的格式應為 org-…");
    }
  });

  it("refuses names that are empty, too long or hold a NUL byte, and a key of the wrong shape", () => {
    const base = { key: KEY, newOrganization: { id: "org-x", name: "X" }, projectName: "N" };
    expect(message({ ...base, newOrganization: { id: "org-x", name: "   " } })).toBe("必填");
    expect(message({ ...base, newOrganization: { id: "org-x", name: "x".repeat(301) } })).not.toBeNull();
    expect(message({ ...base, newOrganization: { id: "org-x", name: "a\0b" } })).toBe("不可包含空字元");
    expect(message({ ...base, projectName: "x".repeat(151) })).toBe("專案名稱過長");
    expect(message({ ...base, key: "short" })).toBe("金鑰格式不正確");
    expect(message({ ...base, key: "sk-proj-has space inside 123456" })).toBe("金鑰格式不正確");
  });
});
