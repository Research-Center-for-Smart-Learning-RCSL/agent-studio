import { describe, expect, it } from "vitest";
import dictionary from "../src/lib/i18n-dictionary.json";
import { countPlan, MAX_IMPORT_ROWS, parseRosterText, planRoster, PROBLEMS } from "../src/lib/roster-import";

const none = new Map<string, string>();

describe("reading pasted text", () => {
  it("takes a tab-separated spreadsheet copy, one student a line, and records the line numbers", () => {
    const { rows } = parseRosterText("410001\tAlice\n410002\tBob\n");
    expect(rows).toEqual([
      { line: 1, studentNo: "410001", name: "Alice" },
      { line: 2, studentNo: "410002", name: "Bob" },
    ]);
  });

  it("takes commas when a line has no tab, and keeps a comma inside a tab-separated name", () => {
    expect(parseRosterText("410001,Alice").rows[0]).toMatchObject({ studentNo: "410001", name: "Alice" });
    expect(parseRosterText("410001\tSmith, Alice").rows[0].name).toBe("Smith, Alice");
  });

  it("skips a header line, blank lines, a byte-order mark and Windows line endings", () => {
    const { rows } = parseRosterText("﻿學號\t姓名\r\n\r\n410001\tAlice\r\n   \r\n410002\tBob");
    expect(rows.map((r) => [r.line, r.studentNo])).toEqual([[3, "410001"], [5, "410002"]]);
  });

  it("recognises English header words only on the first line", () => {
    expect(parseRosterText("Student ID,Name\n1,A").rows).toHaveLength(1);
    // The same word later is just a student number that the plan will judge.
    expect(parseRosterText("1,A\nID,B").rows).toHaveLength(2);
  });

  it("removes the quotes a CSV export puts around cells, and ignores extra columns", () => {
    expect(parseRosterText('"410001","Alice","a@x.test"').rows[0]).toMatchObject({ studentNo: "410001", name: "Alice" });
  });

  it("leaves a missing name empty so the plan can point it out", () => {
    expect(parseRosterText("410001").rows[0]).toMatchObject({ studentNo: "410001", name: "" });
  });

  it("returns at most the limit and says there was more", () => {
    const text = Array.from({ length: MAX_IMPORT_ROWS + 3 }, (_, i) => `${i + 1}\tN`).join("\n");
    const parsed = parseRosterText(text);
    expect(parsed.rows).toHaveLength(MAX_IMPORT_ROWS);
    expect(parsed.tooMany).toBe(true);
    expect(parseRosterText("1\tA").tooMany).toBe(false);
  });
});

describe("planning an import", () => {
  const plan = (text: string, existing = none, options = {}) => planRoster(parseRosterText(text).rows, existing, options);

  it("adds new students, renames changed ones and leaves unchanged ones alone", () => {
    const result = plan("1\tAlice\n2\tBobby\n3\tCara", new Map([["2", "Bob"], ["3", "Cara"]]));
    expect(result.map((r) => r.action)).toEqual(["add", "rename", "same"]);
    expect(result[1].previousName).toBe("Bob");
    expect(countPlan(result)).toEqual({ add: 1, rename: 1, same: 1, error: 0 });
  });

  it("names the problem of each bad row and still plans the good ones", () => {
    const result = plan("\tNo number\n2\n3 3\tSpace\n" + "9".repeat(33) + "\tLong\n4\t" + "n".repeat(81));
    expect(result.map((r) => r.reason)).toEqual([PROBLEMS.noStudentNo, PROBLEMS.noName, PROBLEMS.badStudentNo, PROBLEMS.studentNoTooLong, PROBLEMS.nameTooLong]);
  });

  it("refuses the second use of a student number inside the paste but keeps the first", () => {
    const result = plan("1\tAlice\n1\tAlicia");
    expect(result.map((r) => r.action)).toEqual(["add", "error"]);
    expect(result[1].reason).toBe(PROBLEMS.repeated);
  });

  it("can treat an existing number as a mistake, which is how adding one student by hand works", () => {
    const result = plan("1\tAlice", new Map([["1", "Alice"]]), { existingIsError: true });
    expect(result[0]).toMatchObject({ action: "error", reason: PROBLEMS.exists });
  });

  it("does not let a bad row take a number away from a later good one", () => {
    // The first row is invalid (no name), so it must not make the second "1" look repeated.
    const result = plan("1\n1\tAlice");
    expect(result.map((r) => r.action)).toEqual(["error", "add"]);
  });
});

describe("the messages a teacher sees", () => {
  it("all have an English and a Polish translation", () => {
    for (const locale of ["en", "pl"] as const) {
      const entries = dictionary[locale] as Record<string, string>;
      for (const message of Object.values(PROBLEMS)) expect(entries[message], `${locale}: ${message}`).toBeTruthy();
    }
  });
});
