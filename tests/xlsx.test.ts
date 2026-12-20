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

  it("points a quoted cell at the format that has the quote prefix, and no other cell at one", () => {
    const { sheets, xfs } = readXlsx(xlsx([{ name: "S", headingRows: 1, rows: [["=head", "h2"], ["=1+1", "plain", "@x", 7, null]] }]));
    const [sheet] = sheets;
    const quoted = (ref: string) => /quotePrefix="1"/.test(xfs[sheet.cells.get(ref)!.style]);
    expect(quoted("A2")).toBe(true);
    expect(quoted("C2")).toBe(true);
    // A heading may carry a name someone else typed: it is guarded and still bold.
    expect(quoted("A1")).toBe(true);
    expect(/fontId="1"/.test(xfs[sheet.cells.get("A1")!.style])).toBe(true);
    expect(/numFmtId="49"/.test(xfs[sheet.cells.get("A2")!.style])).toBe(true);
    for (const ref of ["B1", "B2", "D2"]) expect(quoted(ref), ref).toBe(false);
    expect(/fontId="1"/.test(xfs[sheet.cells.get("B1")!.style])).toBe(true);
    expect(xfs.filter((xf) => /quotePrefix="1"/.test(xf))).toHaveLength(2);
  });

  it("states the used range and one workbook view, which the sheet view refers to", () => {
    const { sheets, workbook } = readXlsx(xlsx([{ name: "S", headingRows: 1, rows: [["a", "b", "c"], ["d"], []] }, { name: "Empty", rows: [] }]));
    expect(sheets[0].xml).toMatch(/<dimension ref="A1:C3"\/><sheetViews>/);
    expect(sheets[1].xml).toContain('<dimension ref="A1:A1"/>');
    expect(workbook).toMatch(/<bookViews><workbookView\/><\/bookViews><sheets>/);
    expect(sheets[0].xml).toContain('workbookViewId="0"');
  });

  it("writes the used range for a sheet taller than the JavaScript argument limit", () => {
    const rows = Array.from({ length: 150_001 }, (_, index) => [index === 150_000 ? "last" : null]);
    const [sheet] = readXlsx(xlsx([{ name: "Large", rows }])).sheets;
    expect(sheet.xml).toContain('<dimension ref="A1:A150001"/>');
    expect(sheet.cells.get("A150001")?.value).toBe("last");
  });

  it("caps a cell at Excel's length in UTF-16 units, an emoji counting as two, and never cuts a pair in half", () => {
    const text = (rows: string[]) => readXlsx(xlsx([{ name: "S", rows: [rows] }])).sheets[0].cells;
    const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    // Only emoji: 40,000 units. The cut falls inside the 16,384th pair, so that pair goes whole.
    const emoji = String(text(["\u{1F600}".repeat(20_000)]).get("A1")!.value);
    expect(emoji.length).toBe(32_766);
    expect(lone.test(emoji)).toBe(false);
    // One unit in front shifts the cut so that it falls between two pairs.
    const shifted = String(text(["a" + "\u{1F600}".repeat(20_000)]).get("A1")!.value);
    expect(shifted.length).toBe(32_767);
    expect(lone.test(shifted)).toBe(false);
    // Plain text is cut at the limit, and text under it is left whole.
    expect(String(text(["x".repeat(40_000)]).get("A1")!.value)).toHaveLength(32_767);
    expect(String(text(["x".repeat(32_767)]).get("A1")!.value)).toHaveLength(32_767);
    expect(String(text(["\u{1F600}".repeat(16_383)]).get("A1")!.value)).toHaveLength(32_766);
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

  it("escapes carriage returns and preserves literal SpreadsheetML escape sequences", () => {
    const [sheet] = readXlsx(xlsx([{ name: "S", rows: [["a\rb", "_x0041_", "_x005F_"]] }])).sheets;
    expect(sheet.xml).not.toContain("\r");
    expect(sheet.xml).toContain("a_x000D_b");
    expect(sheet.xml).toContain("_x005F_x0041_");
    expect(grid(sheet)).toEqual([["a\rb", "_x0041_", "_x005F_"]]);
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
