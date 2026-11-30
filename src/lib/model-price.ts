import { z } from "zod";
import type { Locale } from "./i18n";

/** US dollars per million tokens at the standard short-context rate, and the day an administrator last confirmed them. */
export type ModelPrice = { input: number; output: number; as_of: string };

const priceSchema = z.strictObject({
  input: z.number().finite().min(0).max(100000),
  output: z.number().finite().min(0).max(100000),
  as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式應為 YYYY-MM-DD"),
});

/** Validates what an administrator submits or what is loaded; nothing means "no price shown". */
export function parseModelPrice(input: unknown): ModelPrice | null {
  if (input === null || input === undefined) return null;
  const parsed = priceSchema.safeParse(input);
  if (!parsed.success) throw new Error(`價格格式不正確：${parsed.error.issues[0].path.join(".") || "(根)"} ${parsed.error.issues[0].message}`);
  return parsed.data;
}

const amount = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** "$0.10 / $0.50": input and output per million tokens. */
export function formatPrice(price: ModelPrice): string {
  return `$${amount(price.input)} / $${amount(price.output)}`;
}

/** The page people read; its markdown twin below is what the administrator's refresh parses. */
export function pricingPageUrl(locale: Locale): string {
  return locale === "zh-Hant" ? "https://developers.openai.com/zh-Hant/api/docs/pricing" : "https://developers.openai.com/api/docs/pricing";
}
// English on purpose: its table and heading names do not change with the reader's language.
export const PRICING_SOURCE_URL = "https://developers.openai.com/api/docs/pricing.md";

export type ParsedPrices = { prices: Record<string, { input: number; output: number }>; missing: string[] };

const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
const dollars = (cell: string | undefined) => {
  const match = /^\$(\d+(?:\.\d+)?)$/.exec(cell ?? "");
  return match ? Number(match[1]) : null;
};

/**
 * Reads the standard short-context input and output prices of the given models from OpenAI's pricing page (markdown).
 * Only the first table under the "Standard pricing data" heading is read, found by its heading and column names and
 * not by position, because the same models appear again under batch, flex and fast pricing. Anything unexpected
 * throws, and a model the table does not list or prices in another format comes back in `missing`, never as a guess.
 */
export function parseStandardPrices(markdown: string, models: readonly string[]): ParsedPrices {
  const lines = markdown.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^#{2,4}\s*Standard pricing data\s*$/i.test(line.trim()));
  if (heading === -1) throw new Error("價格頁找不到「Standard pricing data」，頁面格式可能已變更");
  let start = heading + 1;
  while (start < lines.length && lines[start].trim() === "") start++;
  const table: string[] = [];
  for (let i = start; i < lines.length && lines[i].trim().startsWith("|"); i++) table.push(lines[i]);
  if (table.length < 2) throw new Error("「Standard pricing data」之後沒有表格，頁面格式可能已變更");
  const header = cells(table[0]);
  const inputColumn = header.indexOf("Short context input");
  const outputColumn = header.indexOf("Short context output");
  if (header[0] !== "Model" || inputColumn === -1 || outputColumn === -1) throw new Error("價格表的欄位名稱與預期不符，頁面格式可能已變更");
  const rows = new Map<string, string[]>();
  for (const line of table.slice(1)) {
    const row = cells(line);
    if (row.every((cell) => /^:?-+:?$/.test(cell))) continue;
    rows.set(row[0].toLowerCase(), row);
  }
  const prices: ParsedPrices["prices"] = {};
  const missing: string[] = [];
  for (const model of models) {
    const row = rows.get(model.toLowerCase());
    const input = dollars(row?.[inputColumn]);
    const output = dollars(row?.[outputColumn]);
    if (input === null || output === null) missing.push(model);
    else prices[model] = { input, output };
  }
  return { prices, missing };
}
