import { strToU8, zipSync } from "fflate";

/** A cell holds text, a number, or nothing. A blank is not a zero: it means there is no figure. */
export type XlsxCell = string | number | null;

export type XlsxSheet = {
  name: string;
  rows: readonly (readonly XlsxCell[])[];
  /** Column widths in characters. */
  widths?: readonly number[];
  /** How many leading rows are headings: shown bold and kept in view when scrolling. */
  headingRows?: number;
};

// A spreadsheet reads a cell that starts like this as a formula once it is edited or saved as CSV. Text is always
// written as a string cell and never as a formula, and these are marked as text with a quote prefix, which shows no
// quote in the cell, so a pasted name cannot become a formula and is not altered.
const FORMULA_START = /^[=+\-@\t\r]/;

// Excel counts a cell's length in UTF-16 units, so an emoji is two.
const MAX_CELL_UNITS = 32_767;
const MAX_ROWS = 1_048_576;
const MAX_COLUMNS = 16_384;

// Characters XML 1.0 cannot hold; one of them would make the file unreadable.
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// SpreadsheetML decodes _xHHHH_ escapes in strings. Protect literal sequences before encoding carriage returns.
function xmlText(value: string): string {
  return value.replace(/_(?=x[0-9a-f]{4}_)/gi, "_x005F_")
    .replace(/\r/g, "_x000D_").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** At most Excel's cell length, cut so that no surrogate pair is left in half. */
function capText(text: string): string {
  if (text.length <= MAX_CELL_UNITS) return text;
  const cut = text.charCodeAt(MAX_CELL_UNITS - 1);
  return text.slice(0, cut >= 0xd800 && cut <= 0xdbff ? MAX_CELL_UNITS - 1 : MAX_CELL_UNITS);
}

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

const FORBIDDEN_SHEET_CHARS = /[[\]:*?/\\]/g;

/** A sheet's name as Excel takes it: no \ / ? * [ ] :, 31 characters at most, not empty, not quoted at its ends, and unique ignoring case. */
export function sheetNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, index) => {
    const base = [...raw.replace(NOT_XML, "").replace(FORBIDDEN_SHEET_CHARS, " ").replace(/^'+|'+$/g, "").trim()].slice(0, 31).join("").trim() || `Sheet${index + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` ${n}`;
      name = `${[...base].slice(0, 31 - suffix.length).join("")}${suffix}`;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

const STYLE_PLAIN = 0;
const STYLE_QUOTED = 1;
const STYLE_HEADING = 2;
// Headings can hold text others wrote (an agent's name heads a column of the comparison), so they are guarded too.
const STYLE_HEADING_QUOTED = 3;

function sheetXml(sheet: XlsxSheet): string {
  if (sheet.rows.length > MAX_ROWS) throw new Error("too many rows for a worksheet");
  const headingRows = sheet.headingRows ?? 0;
  const cols = sheet.widths?.length
    ? `<cols>${sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(Math.max(w, 4), 100)}" customWidth="1"/>`).join("")}</cols>`
    : "";
  const view = headingRows
    ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headingRows}" topLeftCell="A${headingRows + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
    : "";
  let lastColumn = 1;
  const rows = sheet.rows.map((row, r) => {
    if (row.length > MAX_COLUMNS) throw new Error("too many columns for a worksheet");
    lastColumn = Math.max(lastColumn, row.length);
    const cells = row.flatMap((cell, c) => {
      if (cell === null) return [];
      const ref = `${columnName(c)}${r + 1}`;
      if (typeof cell === "number") {
        if (!Number.isFinite(cell)) throw new Error(`cell ${ref} is not a finite number`);
        return [`<c r="${ref}"${r < headingRows ? ` s="${STYLE_HEADING}"` : ""}><v>${cell}</v></c>`];
      }
      const text = capText(cell.replace(NOT_XML, ""));
      const quoted = FORMULA_START.test(text);
      const style = r < headingRows ? (quoted ? STYLE_HEADING_QUOTED : STYLE_HEADING) : quoted ? STYLE_QUOTED : STYLE_PLAIN;
      return [`<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`];
    });
    return `<row r="${r + 1}">${cells.join("")}</row>`;
  });
  const dimension = `A1:${columnName(lastColumn - 1)}${Math.max(1, sheet.rows.length)}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="${dimension}"/>${view}${cols}<sheetData>${rows.join("")}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" quotePrefix="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1" quotePrefix="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

/** A workbook of one or more sheets as .xlsx bytes. Text goes in as strings only: there is no way to write a formula. */
export function xlsx(sheets: readonly XlsxSheet[]): Uint8Array {
  if (sheets.length === 0) throw new Error("a workbook needs a sheet");
  const names = sheetNames(sheets.map((s) => s.name));
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${names.map((n, i) => `<sheet name="${xmlText(n).replace(/"/g, "&quot;")}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ),
    "xl/styles.xml": strToU8(STYLES),
  };
  sheets.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet));
  });
  return zipSync(files);
}
