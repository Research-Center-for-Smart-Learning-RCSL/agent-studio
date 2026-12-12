import { describe, expect, it } from "vitest";
import dictionary from "../src/lib/i18n-dictionary.json";
import { TEACHER_PROBLEMS, teacherEmailSchema } from "../src/lib/class-teacher-input";

describe("teacher email input", () => {
  it("trims and lower-cases, so a person is the same however it was typed", () => {
    expect(teacherEmailSchema.parse("  Teacher@Example.COM ")).toBe("teacher@example.com");
  });

  it("refuses what is not an email, and an address too long to be one", () => {
    for (const bad of ["", "   ", "plain", "a@", "@b.com", "a b@c.com", "a@b", `${"x".repeat(250)}@e.com`]) {
      const parsed = teacherEmailSchema.safeParse(bad);
      expect(parsed.success, bad).toBe(false);
      if (!parsed.success) expect(parsed.error.issues[0].message).toBe(TEACHER_PROBLEMS.badEmail);
    }
  });

  it("has an English and a Polish translation for every message the teacher can be shown", () => {
    for (const locale of ["en", "pl"] as const) {
      const entries = dictionary[locale] as Record<string, string>;
      for (const message of Object.values(TEACHER_PROBLEMS)) expect(entries[message], `${locale}: ${message}`).toBeTruthy();
    }
  });
});
