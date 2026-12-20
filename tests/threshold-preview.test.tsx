import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { classSettingsSchema } from "../src/lib/class-settings-input";

vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)])) }) }));

const { RangesPreview, ZeroTargetWarning, validPair } = await import("../src/app/(app)/classes/[id]/threshold-preview");

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const preview = (red: unknown, yellow: unknown) => renderToStaticMarkup(<RangesPreview red={red} yellow={yellow} />);
const visible = (html: string) => text(html.replace(/<span role="status"[^>]*>[\s\S]*?<\/span>/, ""));
const spoken = (html: string) => text(html.match(/<span role="status"[^>]*>([\s\S]*?)<\/span>/)?.[1] ?? "");

describe("the pair of thresholds the preview accepts", () => {
  it("is exactly what the server accepts", () => {
    const base = { name: "A", statsFrom: null, statsTo: null, countedInputs: ["text"] };
    for (const [red, yellow] of [[3, 6], [0, 0], [6, 6], [1000, 1000], [6, 3], [-1, 3], [3, 1001], [2.5, 6], [3, null], [null, 6], ["3", 6]] as const) {
      const server = classSettingsSchema.safeParse({ ...base, redThreshold: red, yellowThreshold: yellow }).success;
      expect(validPair(red, yellow) !== null, `${red}/${yellow}`).toBe(server);
    }
  });
});

describe("the range preview", () => {
  it("shows the three ranges of the default thresholds", () => {
    expect(visible(preview(3, 6))).toBe("需要關注 0–2 次 持續觀察 3–5 次 已達標 6 次以上");
  });

  it("marks a status the thresholds leave empty as disabled", () => {
    expect(visible(preview(0, 6))).toBe("需要關注 此狀態停用 持續觀察 0–5 次 已達標 6 次以上");
    expect(visible(preview(3, 3))).toBe("需要關注 0–2 次 持續觀察 此狀態停用 已達標 3 次以上");
    expect(visible(preview(1, 2))).toBe("需要關注 0 次 持續觀察 1 次 已達標 2 次以上");
  });

  it("draws a disabled status without its colour", () => {
    const html = preview(0, 0);
    expect(html.match(/ant-tag-(error|warning|success)/g)).toEqual(["ant-tag-success"]);
  });

  it("asks for valid thresholds instead of showing ranges for a cleared, reversed or too large value", () => {
    for (const [red, yellow] of [[null, 6], [6, 3], [3, 1001]]) {
      const html = preview(red, yellow);
      expect(visible(html)).toBe("請先輸入有效的門檻，才能看到各狀態的範圍。");
      expect(html).not.toContain("<ul");
    }
  });

  it("keeps one live region that says the same as the ranges, on one line", () => {
    const html = preview(5, 10);
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(spoken(html)).toBe("需要關注 0–4 次 · 持續觀察 5–9 次 · 已達標 10 次以上");
    expect(html.match(/role="status"/g)).toEqual(preview(null, 10).match(/role="status"/g));
  });

  it("hides the status icons from screen readers, which would read their names", () => {
    const html = preview(3, 6);
    expect(html.match(/role="img"/g)?.length).toBe(html.match(/role="img"[^>]*aria-hidden="true"|aria-hidden="true"[^>]*role="img"/g)?.length);
  });
});

describe("the warning for a target of zero", () => {
  it("appears only when the target is zero and the pair is valid", () => {
    expect(text(renderToStaticMarkup(<ZeroTargetWarning red={0} yellow={0} />))).toContain("達標次數是 0");
    expect(renderToStaticMarkup(<ZeroTargetWarning red={0} yellow={1} />)).toBe("");
    expect(renderToStaticMarkup(<ZeroTargetWarning red={null} yellow={0} />)).toBe("");
  });
});
