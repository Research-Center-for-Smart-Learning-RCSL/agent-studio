import { strFromU8, unzipSync } from "fflate";

export type ReadCell = { value: string | number; type: "string" | "number"; style: number; formula: boolean };
export type ReadSheet = { name: string; cells: Map<string, ReadCell>; xml: string };

const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
  .replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/** Reads back the parts of a workbook the tests care about: sheet names, each cell's value, type and style, and the raw XML. */
export function readXlsx(bytes: Uint8Array): { sheets: ReadSheet[]; files: string[]; styles: string; xfs: string[]; workbook: string } {
  const files = unzipSync(bytes);
  const workbook = strFromU8(files["xl/workbook.xml"]);
  const names = [...workbook.matchAll(/<sheet name="([^"]*)"/g)].map((m) => decode(m[1]));
  const sheets = names.map((name, i): ReadSheet => {
    const xml = strFromU8(files[`xl/worksheets/sheet${i + 1}.xml`]);
    const cells = new Map<string, ReadCell>();
    for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*)>([\s\S]*?)<\/c>/g)) {
      const style = Number(/ s="(\d+)"/.exec(m[2])?.[1] ?? 0);
      const text = /<t[^>]*>([\s\S]*?)<\/t>/.exec(m[3]);
      const number = /<v>([^<]*)<\/v>/.exec(m[3]);
      cells.set(m[1], text ? { value: decode(text[1]), type: "string", style, formula: /<f[ >]/.test(m[3]) } : { value: Number(number![1]), type: "number", style, formula: /<f[ >]/.test(m[3]) });
    }
    return { name, cells, xml };
  });
  const styles = strFromU8(files["xl/styles.xml"]);
  // Only the cell formats: the cell style formats before them also hold xf elements, and a cell's s attribute indexes cellXfs.
  const xfs = [...(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? "").matchAll(/<xf\b[^>]*\/>/g)].map((m) => m[0]);
  return { sheets, files: Object.keys(files), styles, xfs, workbook };
}

/** A sheet as rows of values; a missing cell is null. */
export function grid(sheet: ReadSheet): (string | number | null)[][] {
  const refs = [...sheet.cells.keys()].map((ref) => /^([A-Z]+)(\d+)$/.exec(ref)!);
  const rows = Math.max(0, ...refs.map((m) => Number(m[2])));
  const col = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const cols = Math.max(0, ...refs.map((m) => col(m[1]) + 1));
  return Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => {
    const letters = (() => { let n = c + 1, s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; })();
    return sheet.cells.get(`${letters}${r + 1}`)?.value ?? null;
  }));
}
