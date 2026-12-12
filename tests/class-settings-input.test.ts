import { describe, expect, it } from "vitest";
import dictionary from "../src/lib/i18n-dictionary.json";
import { CLASS_INPUT_KINDS } from "../src/lib/class-settings";
import { classNameSchema, classSettingsSchema, firstSettingsProblem, SETTINGS_PROBLEMS } from "../src/lib/class-settings-input";

const ok = { name: "Section A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text", "next_button"] };
const problem = (patch: Record<string, unknown>) => firstSettingsProblem({ ...ok, ...patch });

describe("class settings input", () => {
  it("accepts the defaults and an open period", () => {
    expect(classSettingsSchema.parse(ok)).toMatchObject({ name: "Section A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null });
    expect(problem({})).toBeUndefined();
  });

  it("takes thresholds from 0 to 1000 and only whole numbers", () => {
    for (const value of [0, 1000]) expect(problem({ redThreshold: value, yellowThreshold: value })).toBeUndefined();
    for (const value of [-1, 1001, 1.5, Number.NaN, "3", null, undefined]) {
      expect(problem({ redThreshold: value }), String(value)).toBe(SETTINGS_PROBLEMS.badThreshold);
    }
  });

  it("lets yellow equal red, but not be below it", () => {
    expect(problem({ redThreshold: 5, yellowThreshold: 5 })).toBeUndefined();
    expect(problem({ redThreshold: 5, yellowThreshold: 4 })).toBe(SETTINGS_PROBLEMS.yellowBelowRed);
  });

  it("takes real calendar dates only", () => {
    expect(problem({ statsFrom: "2026-02-28", statsTo: "2026-03-01" })).toBeUndefined();
    for (const bad of ["2026-02-30", "2026-13-01", "2026-2-3", "26-02-03", "", "2026-02-03T00:00:00Z", "yesterday"]) {
      expect(problem({ statsFrom: bad }), bad).toBe(SETTINGS_PROBLEMS.badDate);
    }
    // A leap day exists only in a leap year.
    expect(problem({ statsFrom: "2028-02-29" })).toBeUndefined();
    expect(problem({ statsFrom: "2027-02-29" })).toBe(SETTINGS_PROBLEMS.badDate);
  });

  it("takes a period of one day, or open on either side, but not one that ends before it starts", () => {
    expect(problem({ statsFrom: "2026-03-01", statsTo: "2026-03-01" })).toBeUndefined();
    expect(problem({ statsFrom: "2026-03-01" })).toBeUndefined();
    expect(problem({ statsTo: "2026-03-01" })).toBeUndefined();
    expect(problem({ statsFrom: "2026-03-02", statsTo: "2026-03-01" })).toBe(SETTINGS_PROBLEMS.periodReversed);
  });

  it("needs at least one kind of input, knows only the four, and stores each once in a fixed order", () => {
    expect(CLASS_INPUT_KINDS).toEqual(["text", "next_button", "touch", "attachment"]);
    expect(problem({ countedInputs: [] })).toBe(SETTINGS_PROBLEMS.noInputKind);
    expect(firstSettingsProblem({ ...ok, countedInputs: ["text", "voice"] })).toBeDefined();
    expect(classSettingsSchema.parse({ ...ok, countedInputs: ["attachment", "text", "text", "touch"] }).countedInputs).toEqual(["text", "touch", "attachment"]);
    expect(classSettingsSchema.parse({ ...ok, countedInputs: ["touch", "text"] }).countedInputs).toEqual(classSettingsSchema.parse({ ...ok, countedInputs: ["text", "touch"] }).countedInputs);
  });

  // The student did nothing in these: the client sends them itself. They must not be selectable, or a class could count them.
  it("refuses the turns the client sends by itself, which are not student interaction", () => {
    for (const automatic of ["next_step", "NEXT STEP", "NEXT_STEP", "timeout", "TIMEOUT", "belly_touched"]) {
      expect(firstSettingsProblem({ ...ok, countedInputs: ["text", automatic] }), automatic).toBeDefined();
    }
  });

  it("trims the name, and refuses an empty one, a long one and control characters", () => {
    expect(classNameSchema.parse("  Section A  ")).toBe("Section A");
    expect(problem({ name: "   " })).toBe(SETTINGS_PROBLEMS.noName);
    expect(problem({ name: "x".repeat(81) })).toBe(SETTINGS_PROBLEMS.nameTooLong);
    expect(problem({ name: "x".repeat(80) })).toBeUndefined();
    expect(problem({ name: "Bad\u0000Name" })).toBe(SETTINGS_PROBLEMS.badName);
  });

  it("refuses anything that is not an object, without throwing", () => {
    for (const bad of [null, undefined, "x", 5, []]) expect(firstSettingsProblem(bad), String(bad)).toBeDefined();
  });

  it("has an English and a Polish translation for every message the teacher can be shown", () => {
    for (const locale of ["en", "pl"] as const) {
      const entries = dictionary[locale] as Record<string, string>;
      for (const message of [...Object.values(SETTINGS_PROBLEMS), "班級已封存，不能修改設定", "無法產生班級代碼，請再試一次"]) {
        expect(entries[message], `${locale}: ${message}`).toBeTruthy();
      }
    }
  });
});
