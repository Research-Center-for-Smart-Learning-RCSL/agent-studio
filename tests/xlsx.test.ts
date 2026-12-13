import { describe, expect, it } from "vitest";
import { sheetNames, xlsx } from "../src/lib/xlsx";
import { grid, readXlsx } from "./support/read-xlsx";

describe("xlsx", () => {
  it("writes the parts a spreadsheet needs", () => {
    const { files, sheets } = readXlsx(xlsx([{ name: "A", rows: [["x"]] }, { name: "B", rows: [[1]] }]));
    expect(files).toEqual(expect.arrayContaining(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]));
    expect(sheets.map((s) => s.name)).toEqual(["A", "B"]);
  });

  it("keeps text as text and numbers as numbers, and leaves a null cell out, so a blank is not a zero", () => {
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [["a", 0, null, 2.5, "7"]] }])).sheets;
    expect(sheet.cells.get("A1")).toMatchObject({ type: "string", value: "a" });
    expect(sheet.cells.get("B1")).toMatchObject({ type: "number", value: 0 });
    expect(sheet.cells.has("C1")).toBe(false);
    expect(sheet.cells.get("D1")).toMatchObject({ type: "number", value: 2.5 });
    expect(sheet.cells.get("E1")).toMatchObject({ type: "string", value: "7" });
  });

  it("never writes a formula, and marks text that would be read as one as text with a quote prefix, leaving it unaltered", () => {
    const risky = ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx", "=cmd|' /C calc'!A0"];
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [[...risky, "plain", "a=b", " =1"]] }])).sheets;
    risky.forEach((text, i) => {
      const cell = sheet.cells.get(`${String.fromCharCode(65 + i)}1`)!;
      expect(cell.value).toBe(text);
      expect(cell.type).toBe("string");
      expect(cell.formula).toBe(false);
      expect(cell.style).toBe(1);
    });
    for (const ref of ["H1", "I1", "J1"]) expect(sheet.cells.get(ref)!.style).toBe(0);
    expect(sheet.xml).not.toContain("<f");
  });

  it("defines the quote-prefix style, so the mark means something", () => {
    expect(readXlsx(xlsx([{ name: "S", rows: [["=1"]] }])).styles).toMatch(/<xf [^>]*quotePrefix="1"/);
  });

  it("escapes markup and drops characters XML cannot hold, which would make the file unreadable", () => {
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [["<b>&\"'</b>", "a\u0000b\u0008c\u000Bd\uFFFEe", "ok\u{1F600}", "lone\uD800x"]] }])).sheets;
    expect(sheet.cells.get("A1")!.value).toBe("<b>&\"'</b>");
    expect(sheet.cells.get("B1")!.value).toBe("abcde");
    expect(sheet.cells.get("C1")!.value).toBe("ok\u{1F600}");
    expect(sheet.cells.get("D1")!.value).toBe("lonex");
  });

  it("keeps spaces and line breaks in text", () => {
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [["  a  b\nc "]] }])).sheets;
    expect(sheet.cells.get("A1")!.value).toBe("  a  b\nc ");
    expect(sheet.xml).toContain('xml:space="preserve"');
  });

  it("writes a carriage return as a character reference, because a bare one is read back as a line feed", () => {
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [["a\rb"]] }])).sheets;
    expect(sheet.xml).not.toContain("\r");
    expect(sheet.xml).toContain("a&#13;b");
  });

  it("addresses columns past Z", () => {
    const row = Array.from({ length: 30 }, (_, i) => i);
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [row] }])).sheets;
    expect(sheet.cells.get("Z1")!.value).toBe(25);
    expect(sheet.cells.get("AA1")!.value).toBe(26);
    expect(sheet.cells.get("AD1")!.value).toBe(29);
  });

  it("makes the heading rows bold and freezes them", () => {
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [["h", 1], ["v", 2]], headingRows: 1 }])).sheets;
    expect(sheet.cells.get("A1")!.style).toBe(2);
    expect(sheet.cells.get("B1")!.style).toBe(2);
    expect(sheet.cells.get("A2")!.style).toBe(0);
    expect(sheet.xml).toContain('state="frozen"');
    expect(readXlsx(xlsx([{ name: "S", rows: [["h"]] }])).sheets[0].xml).not.toContain("frozen");
  });

  it("refuses a number that is not a finite number, rather than write one a spreadsheet cannot read", () => {
    for (const bad of [NaN, Infinity, -Infinity]) expect(() => xlsx([{ name: "S", rows: [[bad]] }])).toThrow();
    expect(() => xlsx([])).toThrow();
  });

  it("round-trips a table", () => {
    const rows = [["學號", "姓名", "n"], ["41200001", "王小明", 3], ["41200002", "李佳穎", null]];
    expect(grid(readXlsx(xlsx([{ name: "成果", rows }])).sheets[0])).toEqual(rows);
  });
});

describe("sheetNames", () => {
  it("removes what Excel refuses, cuts to 31 characters and fills an empty name", () => {
    expect(sheetNames(["a/b\\c?d*e[f]g:h"])).toEqual(["a b c d e f g h"]);
    expect(sheetNames(["x".repeat(40)])[0]).toHaveLength(31);
    expect(sheetNames(["", "  ", "'"])).toEqual(["Sheet1", "Sheet2", "Sheet3"]);
    expect(sheetNames(["'quoted'"])).toEqual(["quoted"]);
  });

  it("keeps names unique ignoring case, within the limit", () => {
    expect(sheetNames(["Results", "results", "RESULTS"])).toEqual(["Results", "results 2", "RESULTS 3"]);
    const long = "y".repeat(31);
    const names = sheetNames([long, long]);
    expect(names[1]).toHaveLength(31);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(2);
  });
});
