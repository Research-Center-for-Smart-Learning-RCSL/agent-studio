import { describe, expect, it } from "vitest";
import { applyLimits, limitViolations, limitsOf, parseModelLimits, problemWith, type ModelLimits } from "../src/lib/model-limits";

// What the probe found for a reasoning model: no temperature, top_p up to 0.98, no "none" or "xhigh" effort.
const luna: ModelLimits = {
  temperature: null,
  top_p: { min: 0, max: 0.98 },
  reasoning_effort: ["minimal", "low", "medium", "high"],
  verbosity: ["low", "medium"],
};

describe("parseModelLimits", () => {
  it("accepts what the probe writes, and nothing or an empty object as no limits", () => {
    expect(parseModelLimits(luna)).toEqual(luna);
    expect(parseModelLimits(null)).toBeNull();
    expect(parseModelLimits(undefined)).toBeNull();
    expect(parseModelLimits({})).toBeNull();
  });

  it("rejects a malformed or contradictory shape instead of enforcing nonsense", () => {
    expect(() => parseModelLimits({ top_p: { min: 1, max: 0 } })).toThrow("模型限制格式不正確");
    expect(() => parseModelLimits({ top_p: { min: 0 } })).toThrow();
    expect(() => parseModelLimits({ top_p: { min: 0, max: Infinity } })).toThrow();
    expect(() => parseModelLimits({ reasoning_effort: [] })).toThrow();
    expect(() => parseModelLimits({ reasoning_effort: ["low", "low"] })).toThrow();
    expect(() => parseModelLimits({ max_output_tokens: { min: 1, max: 2 } })).toThrow();
    expect(() => parseModelLimits("top_p")).toThrow();
  });
});

describe("limitsOf", () => {
  const presets = [{ model: "gpt-6-luna", limits: luna }, { model: "gpt-6.2-sol", limits: null }, { model: "other" }];
  it("finds a preset's limits ignoring case, and knows nothing about other models", () => {
    expect(limitsOf("GPT-6-Luna", presets)).toEqual(luna);
    expect(limitsOf(" gpt-6-luna ", presets)).toEqual(luna);
    expect(limitsOf("gpt-6.2-sol", presets)).toBeNull();
    expect(limitsOf("other", presets)).toBeNull();
    expect(limitsOf("unknown-model", presets)).toBeNull();
  });
});

describe("problemWith", () => {
  it("flags a setting the model rejects, one outside its range and a choice it does not offer", () => {
    expect(problemWith({ temperature: 1 }, "temperature", luna)).toBe("unsupported");
    expect(problemWith({ top_p: 1 }, "top_p", luna)).toBe("range");
    expect(problemWith({ top_p: 0.98 }, "top_p", luna)).toBeNull();
    expect(problemWith({ top_p: 0 }, "top_p", luna)).toBeNull();
    expect(problemWith({ reasoning: { effort: "xhigh" } }, "reasoning.effort", luna)).toBe("choice");
    expect(problemWith({ text: { verbosity: "high" } }, "text.verbosity", luna)).toBe("choice");
    expect(problemWith({ text: { verbosity: "low" } }, "text.verbosity", luna)).toBeNull();
  });

  it("never flags a setting that is not set, and enforces nothing without limits or for an unmeasured setting", () => {
    expect(problemWith({}, "temperature", luna)).toBeNull();
    expect(problemWith({ temperature: null, top_p: null }, "top_p", luna)).toBeNull();
    expect(problemWith({ top_p: 1, temperature: 2 }, "top_p", null)).toBeNull();
    expect(problemWith({ top_p: 5 }, "top_p", { temperature: null })).toBeNull();
  });
});

describe("limitViolations", () => {
  it("names every setting that breaks the limits, in Chinese for the server's error", () => {
    expect(limitViolations({ temperature: 0.5, top_p: 1, reasoning: { effort: "none" }, text: { verbosity: "high" } }, luna, "gpt-6-luna")).toEqual([
      "gpt-6-luna 不支援 temperature",
      "top_p 必須介於 0 與 0.98 之間",
      "reasoning.effort 只能是 minimal、low、medium、high",
      "text.verbosity 只能是 low、medium",
    ]);
    expect(limitViolations({ top_p: 0.5 }, luna, "gpt-6-luna")).toEqual([]);
    expect(limitViolations({ top_p: 5 }, null, "anything")).toEqual([]);
  });
});

describe("applyLimits", () => {
  it("carries settings to another model: removes what it rejects, moves numbers to the nearest bound, drops unavailable choices", () => {
    const { settings, changes } = applyLimits(
      { temperature: 0.7, top_p: 1, reasoning: { effort: "xhigh" }, text: { verbosity: "high", other: 1 }, max_output_tokens: 500, truncation: "auto" },
      luna,
    );
    expect(settings).toEqual({ temperature: null, top_p: 0.98, reasoning: null, text: { other: 1 }, max_output_tokens: 500, truncation: "auto" });
    expect(changes).toEqual([
      { field: "temperature", from: 0.7, to: null },
      { field: "top_p", from: 1, to: 0.98 },
      { field: "reasoning.effort", from: "xhigh", to: null },
      { field: "text.verbosity", from: "high", to: null },
    ]);
  });

  it("raises a value below the minimum to it", () => {
    expect(applyLimits({ temperature: 0.1 }, { temperature: { min: 0.5, max: 1 } }).settings.temperature).toBe(0.5);
  });

  it("leaves settings that already fit, and everything when the model has no limits", () => {
    const fits = { top_p: 0.5, reasoning: { effort: "low" } };
    expect(applyLimits(fits, luna)).toEqual({ settings: fits, changes: [] });
    const anything = { temperature: 2, top_p: 1 };
    expect(applyLimits(anything, null)).toEqual({ settings: anything, changes: [] });
  });

  it("does not mutate its input", () => {
    const input = { top_p: 1, reasoning: { effort: "xhigh" } };
    applyLimits(input, luna);
    expect(input).toEqual({ top_p: 1, reasoning: { effort: "xhigh" } });
  });
});
