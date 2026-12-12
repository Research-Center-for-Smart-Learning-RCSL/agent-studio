import { describe, expect, it } from "vitest";
import { CLASS_CODE_LENGTH, CLASS_CODE_PATTERN, newClassCode } from "../src/lib/class-code";

describe("class codes", () => {
  it("are six characters of the unambiguous alphabet", () => {
    for (let i = 0; i < 500; i++) {
      const code = newClassCode();
      expect(code).toHaveLength(CLASS_CODE_LENGTH);
      expect(code).toMatch(CLASS_CODE_PATTERN);
      expect(code).not.toMatch(/[01IO]/);
    }
  });

  it("do not repeat in a thousand draws, so a collision is the rare case the creator retries", () => {
    expect(new Set(Array.from({ length: 1000 }, newClassCode)).size).toBe(1000);
  });

  it("is checked by the pattern, which refuses lowercase, a wrong length and the confusable characters", () => {
    expect(CLASS_CODE_PATTERN.test("ABC234")).toBe(true);
    for (const bad of ["abc234", "ABC23", "ABC2345", "ABC0O1", ""]) expect(CLASS_CODE_PATTERN.test(bad)).toBe(false);
  });
});
