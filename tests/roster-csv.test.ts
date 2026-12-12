import { describe, expect, it } from "vitest";
import { rosterCsv } from "@/lib/roster-csv";
import { parseRosterText } from "@/lib/roster-import";

describe("rosterCsv", () => {
  it("is the header alone for the template, with a byte order mark and CRLF", () => {
    expect(rosterCsv()).toBe("﻿學號,姓名\r\n");
  });

  it("lists students after the header", () => {
    expect(rosterCsv([{ studentNo: "41200001", name: "王小明" }])).toBe("﻿學號,姓名\r\n41200001,王小明\r\n");
  });

  it("quotes cells that hold a separator, a quote or a line break", () => {
    expect(rosterCsv([{ studentNo: "1", name: 'A, "B"' }])).toContain('1,"A, ""B"""');
  });

  it("keeps a spreadsheet from running a name as a formula", () => {
    const csv = rosterCsv([{ studentNo: "1", name: "=HYPERLINK(\"http://x\")" }, { studentNo: "2", name: "+1" }, { studentNo: "3", name: "@a" }]);
    for (const line of csv.split("\r\n").slice(1, 4)) expect(line.split(",")[1].replace(/^"/, "")).toMatch(/^'/);
  });

  it("reads back through the import, so a downloaded list can be edited and pasted", () => {
    const students = [{ studentNo: "41200001", name: "王小明" }, { studentNo: "41200002", name: 'A, "B"' }];
    const { rows } = parseRosterText(rosterCsv(students));
    expect(rows.map((r) => ({ studentNo: r.studentNo, name: r.name }))).toEqual(students);
  });

  it("gives an empty import for the template, so pasting it as it is adds nobody", () => {
    expect(parseRosterText(rosterCsv()).rows).toEqual([]);
  });
});
