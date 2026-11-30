import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatPrice, parseModelPrice, parseStandardPrices, pricingPageUrl } from "../src/lib/model-price";

const HEADER = "| Model | Short context input | Short context output | Short context cached input | Long context input | Long context output |";
const SEPARATOR = "| --- | --- | --- | --- | --- | --- |";
const page = (standard: string[], extra = "") => `# 定價

### Standard pricing data

${HEADER}
${SEPARATOR}
${standard.join("\n")}

Some prose.

### Batch pricing data

${HEADER}
${SEPARATOR}
| gpt-6-luna | $0.05 | $0.25 | $0.005 | $0.10 | $0.375 |
| gpt-6.1-terra | $0.50 | $2.50 | $0.025 | $1.00 | $3.75 |
${extra}`;
const STANDARD = [
  "| gpt-6.2-astra | $8.00 | $40.00 | $0.40 | $16.00 | $60.00 |",
  "| gpt-6.1-terra | $1.00 | $5.00 | $0.05 | $2.00 | $7.50 |",
  "| gpt-6-luna | $0.10 | $0.50 | $0.01 | $0.20 | $0.75 |",
];

describe("parseStandardPrices", () => {
  it("reads the standard short-context input and output prices, not the batch ones listed later", () => {
    const { prices, missing } = parseStandardPrices(page(STANDARD), ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-astra"]);
    expect(prices).toEqual({
      "gpt-6-luna": { input: 0.1, output: 0.5 },
      "gpt-6.1-terra": { input: 1, output: 5 },
      "gpt-6.2-astra": { input: 8, output: 40 },
    });
    expect(missing).toEqual([]);
  });

  it("finds columns by name, so a reordered table still gives the right numbers", () => {
    const reordered = `### Standard pricing data

| Model | Short context cached input | Short context output | Short context input |
| --- | --- | --- | --- |
| gpt-6-luna | $0.01 | $0.50 | $0.10 |
`;
    expect(parseStandardPrices(reordered, ["gpt-6-luna"]).prices["gpt-6-luna"]).toEqual({ input: 0.1, output: 0.5 });
  });

  it("matches model names ignoring case, and keeps the name as the administrator typed it", () => {
    expect(Object.keys(parseStandardPrices(page(STANDARD), ["GPT-6-Luna"]).prices)).toEqual(["GPT-6-Luna"]);
  });

  it("reports a model the table does not list, or prices in another format, instead of guessing", () => {
    const rows = [...STANDARD, "| gpt-7 | - | $9.00 | $1.00 | $1.00 | $1.00 |", "| gpt-8 | $1.00 | contact sales | $1.00 | $1.00 | $1.00 |"];
    const { prices, missing } = parseStandardPrices(page(rows), ["gpt-6-luna", "gpt-7", "gpt-8", "unknown"]);
    expect(Object.keys(prices)).toEqual(["gpt-6-luna"]);
    expect(missing).toEqual(["gpt-7", "gpt-8", "unknown"]);
  });

  it("does not take a price from another tier when the standard table lacks the model", () => {
    const { prices, missing } = parseStandardPrices(page(["| gpt-6.2-astra | $8.00 | $40.00 | $0.40 | $16.00 | $60.00 |"]), ["gpt-6-luna"]);
    expect(prices).toEqual({});
    expect(missing).toEqual(["gpt-6-luna"]);
  });

  it("throws on a changed page instead of returning nothing quietly", () => {
    expect(() => parseStandardPrices("# Pricing\n\nNothing here.", ["gpt-6-luna"])).toThrow("頁面格式可能已變更");
    expect(() => parseStandardPrices("### Standard pricing data\n\nno table", ["gpt-6-luna"])).toThrow("頁面格式可能已變更");
    expect(() => parseStandardPrices("### Standard pricing data\n\n| Model | Input | Output |\n| --- | --- | --- |\n| a | $1 | $2 |", ["a"])).toThrow("欄位名稱與預期不符");
    expect(() => parseStandardPrices("### Standard pricing data\n\n| Name | Short context input | Short context output |\n| --- | --- | --- |\n| a | $1 | $2 |", ["a"])).toThrow("欄位名稱與預期不符");
  });

  it("handles CRLF line endings", () => {
    expect(parseStandardPrices(page(STANDARD).replace(/\n/g, "\r\n"), ["gpt-6-luna"]).prices["gpt-6-luna"]).toEqual({ input: 0.1, output: 0.5 });
  });

  // Skipped when the saved copy of the live page is absent; it guards the parser against the real format.
  const fixture = process.env.PRICING_FIXTURE;
  it.skipIf(!fixture)("reads the real page", () => {
    const { prices, missing } = parseStandardPrices(readFileSync(fixture as string, "utf8"), ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.2-astra"]);
    expect(missing).toEqual([]);
    expect(prices["gpt-6-luna"]).toEqual({ input: 0.1, output: 0.5 });
  });
});

describe("parseModelPrice and formatPrice", () => {
  it("accepts a valid price, nothing as no price, and rejects malformed ones", () => {
    expect(parseModelPrice({ input: 0.1, output: 0.5, as_of: "2026-11-30" })).toEqual({ input: 0.1, output: 0.5, as_of: "2026-11-30" });
    expect(parseModelPrice(null)).toBeNull();
    expect(parseModelPrice(undefined)).toBeNull();
    expect(() => parseModelPrice({ input: -1, output: 1, as_of: "2026-11-30" })).toThrow("價格格式不正確");
    expect(() => parseModelPrice({ input: 1, output: 1, as_of: "yesterday" })).toThrow();
    expect(() => parseModelPrice({ input: 1, output: 1 })).toThrow();
    expect(() => parseModelPrice({ input: 1, output: 1, as_of: "2026-11-30", extra: 1 })).toThrow();
  });

  it("shows two decimals at least and keeps sub-cent precision", () => {
    expect(formatPrice({ input: 0.1, output: 0.5, as_of: "2026-11-30" })).toBe("$0.10 / $0.50");
    expect(formatPrice({ input: 8, output: 40, as_of: "2026-11-30" })).toBe("$8.00 / $40.00");
    expect(formatPrice({ input: 0.125, output: 1234.5, as_of: "2026-11-30" })).toBe("$0.125 / $1,234.50");
  });
});

describe("pricingPageUrl", () => {
  it("points Chinese readers at the Chinese page and everyone else at the English one", () => {
    expect(pricingPageUrl("zh-Hant")).toBe("https://developers.openai.com/zh-Hant/api/docs/pricing");
    expect(pricingPageUrl("en")).toBe("https://developers.openai.com/api/docs/pricing");
    expect(pricingPageUrl("pl")).toBe("https://developers.openai.com/api/docs/pricing");
  });
});
