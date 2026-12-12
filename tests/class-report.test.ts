import { describe, expect, it } from "vitest";
import { CLASS_INPUT_KINDS } from "../src/lib/class-settings";
import { lightCounts, lightOf, reportRows, SAMPLE_STUDENTS } from "../src/lib/class-report";

const NOW = new Date("2026-12-13T12:00:00Z");
const DEFAULTS = { countedInputs: CLASS_INPUT_KINDS, redThreshold: 3, yellowThreshold: 6 };

describe("the light", () => {
  it("is red below the red threshold, yellow below the yellow one, green from there", () => {
    expect([0, 2, 3, 5, 6, 40].map((n) => lightOf(n, 3, 6))).toEqual(["red", "red", "yellow", "yellow", "green", "green"]);
  });

  it("is never red when the red threshold is zero, and never yellow when both thresholds are equal", () => {
    expect(lightOf(0, 0, 4)).toBe("yellow");
    expect([0, 4, 5].map((n) => lightOf(n, 4, 4))).toEqual(["red", "green", "green"]);
  });
});

describe("a row of the report", () => {
  const student = SAMPLE_STUDENTS.find((s) => s.studentNo === "S04")!;

  it("adds only the kinds the class counts", () => {
    expect(reportRows([student], DEFAULTS, NOW)[0]).toMatchObject({ effective: 6, light: "green" });
    expect(reportRows([student], { ...DEFAULTS, countedInputs: ["text", "touch", "attachment"] }, NOW)[0]).toMatchObject({ effective: 1, light: "red" });
    expect(reportRows([student], { ...DEFAULTS, countedInputs: [] }, NOW)[0]).toMatchObject({ effective: 0, light: "red" });
  });

  it("divides by the conversations, and says nothing when there are none", () => {
    const [row] = reportRows([student], DEFAULTS, NOW);
    expect(row.averageTurns).toBe(3);
    expect(reportRows([{ ...student, conversations: 0 }], DEFAULTS, NOW)[0].averageTurns).toBeNull();
    expect(reportRows([{ ...student, conversations: 3 }], { ...DEFAULTS, countedInputs: ["text"] }, NOW)[0].averageTurns).toBe(0.3);
  });

  it("dates the last use from today, and has none for a student who never used it", () => {
    const rows = reportRows(SAMPLE_STUDENTS, DEFAULTS, NOW);
    expect(rows.find((r) => r.studentNo === "S01")!.lastUsed).toBe("2026-12-13");
    expect(rows.find((r) => r.studentNo === "S06")!.lastUsed).toBe("2026-12-07");
    expect(rows.find((r) => r.studentNo === "S07")!.lastUsed).toBeNull();
  });

  it("counts the lights of the whole class", () => {
    expect(lightCounts(reportRows(SAMPLE_STUDENTS, DEFAULTS, NOW))).toEqual({ red: 2, yellow: 2, green: 6 });
    expect(lightCounts([])).toEqual({ red: 0, yellow: 0, green: 0 });
  });
});

describe("the sample students", () => {
  it("show every light under the default thresholds, including both edges of them", () => {
    const rows = reportRows(SAMPLE_STUDENTS, DEFAULTS, NOW);
    expect(new Set(rows.map((r) => r.light))).toEqual(new Set(["red", "yellow", "green"]));
    expect(rows.some((r) => r.effective === DEFAULTS.redThreshold)).toBe(true);
    expect(rows.some((r) => r.effective === DEFAULTS.yellowThreshold)).toBe(true);
  });

  it("have a student whose light changes with the Next button, so the setting can be seen working", () => {
    const withButton = reportRows(SAMPLE_STUDENTS, DEFAULTS, NOW);
    const without = reportRows(SAMPLE_STUDENTS, { ...DEFAULTS, countedInputs: ["text", "touch", "attachment"] }, NOW);
    expect(withButton.filter((r, i) => r.light !== without[i].light).length).toBeGreaterThan(0);
  });

  it("are not the students of any class", () => {
    expect(SAMPLE_STUDENTS.every((s) => s.name.startsWith("範例學生") && /^S\d\d$/.test(s.studentNo))).toBe(true);
  });
});
