import { describe, expect, it } from "vitest";
import { CLASS_INPUT_KINDS } from "../src/lib/class-settings";
import { lightCounts, lightOf, lightRanges, periodBounds, reportRows, type LightRange, type StudentCounts } from "../src/lib/class-report";

const DEFAULTS = { countedInputs: CLASS_INPUT_KINDS, redThreshold: 3, yellowThreshold: 6 };
// A student who can be looked up always has at least one agent, as addUp gives it; the figures of that one are the totals.
const student = (over: Partial<StudentCounts> = {}): StudentCounts => {
  const figures = { byKind: { text: 1, next_button: 5, touch: 0, attachment: 0 }, conversations: 2, lastUsed: "2026-12-09", ...over };
  return { rosterId: "r1", studentNo: "1", name: "A", state: "ready", ...figures, byAgent: { agt_1: { byKind: figures.byKind, conversations: figures.conversations, lastUsed: figures.lastUsed } }, ...over };
};

describe("the light", () => {
  it("is red below the red threshold, yellow below the yellow one, green from there", () => {
    expect([0, 2, 3, 5, 6, 40].map((n) => lightOf(n, 3, 6))).toEqual(["red", "red", "yellow", "yellow", "green", "green"]);
  });

  it("is never red when the red threshold is zero, and never yellow when both thresholds are equal", () => {
    expect(lightOf(0, 0, 4)).toBe("yellow");
    expect([0, 4, 5].map((n) => lightOf(n, 4, 4))).toEqual(["red", "green", "green"]);
  });
});

describe("the ranges of the statuses", () => {
  it("covers the counts the issue lists for each pair of thresholds", () => {
    expect(lightRanges(3, 6)).toEqual({ red: { from: 0, to: 2 }, yellow: { from: 3, to: 5 }, green: { from: 6, to: null } });
    expect(lightRanges(5, 10)).toEqual({ red: { from: 0, to: 4 }, yellow: { from: 5, to: 9 }, green: { from: 10, to: null } });
    expect(lightRanges(0, 6)).toEqual({ red: null, yellow: { from: 0, to: 5 }, green: { from: 6, to: null } });
    expect(lightRanges(3, 3)).toEqual({ red: { from: 0, to: 2 }, yellow: null, green: { from: 3, to: null } });
    expect(lightRanges(0, 0)).toEqual({ red: null, yellow: null, green: { from: 0, to: null } });
  });

  it("puts every count in the status lightOf gives it, at the exact cutoffs too", () => {
    const inRange = (n: number, range: LightRange | null) => range !== null && n >= range.from && (range.to === null || n <= range.to);
    for (let red = 0; red <= 8; red++) {
      for (let yellow = red; yellow <= 8; yellow++) {
        const ranges = lightRanges(red, yellow);
        for (let n = 0; n <= 10; n++) {
          const holders = (["red", "yellow", "green"] as const).filter((light) => inRange(n, ranges[light]));
          expect(holders, `${n} under ${red}/${yellow}`).toEqual([lightOf(n, red, yellow)]);
        }
      }
    }
  });
});

describe("a row of the report", () => {
  it("adds only the kinds the class counts", () => {
    expect(reportRows([student()], DEFAULTS)[0]).toMatchObject({ effective: 6, light: "green" });
    expect(reportRows([student()], { ...DEFAULTS, countedInputs: ["text", "touch", "attachment"] })[0]).toMatchObject({ effective: 1, light: "red" });
    expect(reportRows([student()], { ...DEFAULTS, countedInputs: [] })[0]).toMatchObject({ effective: 0, light: "red" });
  });

  it("divides by the conversations, and says nothing when there are none", () => {
    expect(reportRows([student()], DEFAULTS)[0].averageTurns).toBe(3);
    expect(reportRows([student({ conversations: 0 })], DEFAULTS)[0].averageTurns).toBeNull();
    expect(reportRows([student({ conversations: 3 })], { ...DEFAULTS, countedInputs: ["text"] })[0].averageTurns).toBe(0.3);
  });

  it("gives a light only to a student who can be looked up, since a red one for someone not asked about would be false", () => {
    for (const state of ["unbound", "noAccount"] as const) {
      expect(reportRows([student({ state, byKind: { text: 0, next_button: 0, touch: 0, attachment: 0 }, conversations: 0, lastUsed: null })], DEFAULTS)[0].light).toBeNull();
    }
    expect(reportRows([student({ state: "ready", byKind: { text: 0, next_button: 0, touch: 0, attachment: 0 }, conversations: 0 })], DEFAULTS)[0].light).toBe("red");
  });

  it("keeps the student and the day as given", () => {
    expect(reportRows([student({ rosterId: "x9", lastUsed: "2026-01-02" })], DEFAULTS)[0]).toMatchObject({ rosterId: "x9", lastUsed: "2026-01-02" });
  });

  it("counts the lights of the whole class, leaving out those without one", () => {
    const rows = reportRows(
      [
        student({ rosterId: "a", byKind: { text: 0, next_button: 0, touch: 0, attachment: 0 } }),
        student({ rosterId: "b", byKind: { text: 4, next_button: 0, touch: 0, attachment: 0 } }),
        student({ rosterId: "c", byKind: { text: 9, next_button: 0, touch: 0, attachment: 0 } }),
        student({ rosterId: "d", byKind: { text: 9, next_button: 0, touch: 0, attachment: 0 } }),
        student({ rosterId: "e", state: "unbound" }),
      ],
      DEFAULTS,
    );
    expect(lightCounts(rows)).toEqual({ red: 1, yellow: 1, green: 2 });
    expect(lightCounts([])).toEqual({ red: 0, yellow: 0, green: 0 });
  });
});

describe("the reporting period as Taipei time", () => {
  it("starts at the first day's midnight and ends before the midnight after the last day, so both days are in", () => {
    expect(periodBounds("2026-09-14", "2027-01-15")).toEqual({ since: "2026-09-14T00:00:00+08:00", until: "2027-01-16T00:00:00+08:00" });
  });

  it("leaves an open end out", () => {
    expect(periodBounds(null, null)).toEqual({});
    expect(periodBounds("2026-09-14", null)).toEqual({ since: "2026-09-14T00:00:00+08:00" });
    expect(periodBounds(null, "2026-09-14")).toEqual({ until: "2026-09-15T00:00:00+08:00" });
  });

  it("carries over months, years and a leap day", () => {
    expect(periodBounds(null, "2026-12-31")?.until).toBe("2027-01-01T00:00:00+08:00");
    expect(periodBounds(null, "2026-02-28")?.until).toBe("2026-03-01T00:00:00+08:00");
    expect(periodBounds(null, "2028-02-28")?.until).toBe("2028-02-29T00:00:00+08:00");
    expect(periodBounds(null, "2028-02-29")?.until).toBe("2028-03-01T00:00:00+08:00");
    expect(periodBounds(null, "2026-04-30")?.until).toBe("2026-05-01T00:00:00+08:00");
  });

  it("refuses a date that is not a real one, on either end", () => {
    for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-1-1", "26-01-01", "", "2026-01-01T00:00", " 2026-01-01"]) {
      expect(periodBounds(bad, null)).toBeNull();
      expect(periodBounds(null, bad)).toBeNull();
    }
  });
});

describe("a student for whom no agent was given", () => {
  it("has no light, as a light would come from nothing", () => {
    expect(reportRows([student({ state: "noAgents", byKind: { text: 0, next_button: 0, touch: 0, attachment: 0 }, conversations: 0, lastUsed: null })], DEFAULTS)[0].light).toBeNull();
  });
});
