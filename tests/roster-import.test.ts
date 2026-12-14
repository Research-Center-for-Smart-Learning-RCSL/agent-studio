import { describe, expect, it } from "vitest";
import dictionary from "../src/lib/i18n-dictionary.json";
import { countPlan, MAX_IMPORT_ROWS, normalizeStudentNo, parseEmail, parseRosterText, planRoster, PROBLEMS } from "../src/lib/roster-import";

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

describe("quoted cells, as a spreadsheet exports them", () => {
  it("keeps a separator inside quotes in the cell, for commas and tabs", () => {
    expect(parseRosterText('1,"Smith, John"').rows[0]).toMatchObject({ studentNo: "1", name: "Smith, John" });
    expect(parseRosterText('1\t"A\tB"').rows[0]).toMatchObject({ studentNo: "1", name: "A\tB" });
  });

  it("reads a doubled quote as one quote and a quoted line break as part of the cell", () => {
    expect(parseRosterText('1,"He said ""hi"""').rows[0].name).toBe('He said "hi"');
    const { rows } = parseRosterText('1\t"Am\ny"\n2\tBob');
    expect(rows.map((r) => [r.line, r.studentNo, r.name])).toEqual([[1, "1", "Am\ny"], [3, "2", "Bob"]]);
  });

  it("does not take a quote in the middle of a cell as the start of a quoted cell", () => {
    expect(parseRosterText("1,5\" Ann").rows[0].name).toBe('5" Ann');
  });
});

describe("header line", () => {
  it("is recognized in the common spellings", () => {
    for (const header of ["學號,姓名", "座號\t姓名", "Name,Student ID", "student id\tname", "No.,Name"]) {
      // One delimiter per paste: the data line uses the same one as the header.
      const sep = header.includes("\t") ? "\t" : ",";
      expect(parseRosterText(`${header}\n1${sep}Alice`).rows.map((r) => r.studentNo), header).toEqual(["1"]);
    }
  });

  it("is not mistaken for a student whose number is a header word, unless every cell is one", () => {
    expect(parseRosterText("id\tAlice").rows).toEqual([{ line: 1, studentNo: "id", name: "Alice" }]);
    expect(parseRosterText("no,Bob").rows[0].studentNo).toBe("no");
  });

  it("is only looked for on the first line", () => {
    expect(parseRosterText("1\tAlice\n學號\t姓名").rows.map((r) => r.studentNo)).toEqual(["1", "學號"]);
  });

  it("does not turn lines of only separators into students", () => {
    expect(parseRosterText("1,Alice\n,\n,,\n2,Bob").rows.map((r) => [r.line, r.studentNo])).toEqual([[1, "1"], [4, "2"]]);
  });
});

describe("student numbers that only look different", () => {
  it("treats full-width digits as the ordinary ones, in the plan and against what is stored", () => {
    expect(normalizeStudentNo("１２３")).toBe("123");
    const plan = planRoster(parseRosterText("１２３\tAmy\n123\tBob").rows, none);
    expect(plan.map((p) => [p.studentNo, p.action, p.reason])).toEqual([["123", "add", undefined], ["123", "error", PROBLEMS.repeated]]);
    expect(planRoster(parseRosterText("１２３\tAmy").rows, new Map([["123", "Amy"]]))[0].action).toBe("same");
  });

  it("refuses invisible format characters, which would make two equal-looking numbers different", () => {
    const row = parseRosterText("12\u200B3\tAmy").rows;
    expect(planRoster(row, none)[0]).toMatchObject({ action: "error", reason: PROBLEMS.badStudentNo });
  });

  it("keeps letter case", () => {
    expect(planRoster(parseRosterText("a1\tX\nA1\tY").rows, none).map((p) => p.action)).toEqual(["add", "add"]);
  });
});

describe("control characters", () => {
  it("are refused in a name, so the database never gets a NUL", () => {
    expect(planRoster([{ line: 1, studentNo: "1", name: "Bad\u0000Name" }], none)[0]).toMatchObject({ action: "error", reason: PROBLEMS.badName });
    expect(planRoster([{ line: 1, studentNo: "1", name: "Bad\u0007" }], none)[0].action).toBe("error");
  });
});

describe("the email a teacher gives for a student", () => {
  it("is trimmed and lower-cased, and empty means none", () => {
    expect(parseEmail("  Student@Example.COM ")).toEqual({ email: "student@example.com" });
    expect(parseEmail("   ")).toEqual({ email: null });
    expect(parseEmail("")).toEqual({ email: null });
  });

  it("reads a full-width address the way the accounts are kept", () => {
    expect(parseEmail("ａ＠ｅｘａｍｐｌｅ．ｃｏｍ")).toEqual({ email: "a@example.com" });
  });

  it("refuses what is not shaped like an address, or has invisible or oversized parts", () => {
    for (const bad of ["student", "a@b", "a b@example.com", "@example.com", "a@@example.com", "a​@example.com", `${"x".repeat(250)}@example.com`]) {
      expect(parseEmail(bad), bad).toEqual({ email: null, problem: PROBLEMS.badEmail });
    }
  });
});
