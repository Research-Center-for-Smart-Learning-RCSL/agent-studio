import { describe, expect, it } from "vitest";
import { applyLimits, availability, fixedValues, limitViolations, limitsOf, parseModelLimits, problemWith, type ModelLimits } from "../src/lib/model-limits";

// As measured on 2026-11-30: any temperature or top_p only while reasoning.effort is "none"; otherwise the defaults only.
const luna: ModelLimits = {
  temperature: { min: 0, max: 2 },
  top_p: { min: 0, max: 1 },
  reasoning_effort: ["none", "low", "medium", "high", "xhigh", "max"],
  verbosity: ["low", "medium", "high"],
  sampling_efforts: ["none"],
  always: { temperature: [1], top_p: [0, 0.98] },
};
// The "sol" models have no "none" effort, so their sampling settings can never be changed.
const sol: ModelLimits = {
  temperature: null,
  top_p: null,
  reasoning_effort: ["low", "medium", "high", "xhigh", "max"],
  verbosity: ["low", "medium", "high"],
  always: { temperature: [1], top_p: [0, 1] },
};
const none = { reasoning: { effort: "none" } };

describe("parseModelLimits", () => {
  it("accepts what the probe writes, and nothing or an empty object as no limits", () => {
    expect(parseModelLimits(luna)).toEqual(luna);
    expect(parseModelLimits(sol)).toEqual(sol);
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
    expect(() => parseModelLimits({ sampling_efforts: [] })).toThrow();
    expect(() => parseModelLimits({ always: { temperature: ["1"] } })).toThrow();
    expect(() => parseModelLimits({ always: { other: [1] } })).toThrow();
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

describe("availability", () => {
  it("frees the sampling settings only under the efforts that allow them", () => {
    expect(availability("temperature", none, luna)).toEqual({ state: "free", range: { min: 0, max: 2 } });
    expect(availability("top_p", none, luna)).toEqual({ state: "free", range: { min: 0, max: 1 } });
    const locked = { state: "needs-effort", efforts: ["none"], range: { min: 0, max: 2 } };
    expect(availability("temperature", { reasoning: { effort: "low" } }, luna)).toEqual(locked);
    expect(availability("temperature", {}, luna)).toEqual(locked);
  });

  it("says never for a model that takes nothing beyond the defaults, and unknown without measurements", () => {
    expect(availability("top_p", none, sol)).toEqual({ state: "never" });
    expect(availability("top_p", {}, null)).toEqual({ state: "unknown" });
    expect(availability("top_p", {}, { verbosity: ["low"] })).toEqual({ state: "unknown" });
  });
});

describe("fixedValues", () => {
  it("lists the values a locked setting still takes, so the editor can say what to enter", () => {
    expect(fixedValues("top_p", luna)).toEqual([0, 0.98]);
    expect(fixedValues("temperature", luna)).toEqual([1]);
    expect(fixedValues("top_p", sol)).toEqual([0, 1]);
    expect(fixedValues("top_p", { verbosity: ["low"] })).toEqual([]);
    expect(fixedValues("top_p", null)).toEqual([]);
  });
});

describe("problemWith", () => {
  it("accepts any value in range while the effort is none", () => {
    expect(problemWith({ ...none, temperature: 0.5, top_p: 0.5 }, "temperature", luna)).toBeNull();
    expect(problemWith({ ...none, temperature: 0.5, top_p: 0.5 }, "top_p", luna)).toBeNull();
    expect(problemWith({ ...none, temperature: 3 }, "temperature", luna)).toBe("range");
  });

  it("rejects the same values once another effort, or none, is set", () => {
    expect(problemWith({ reasoning: { effort: "high" }, temperature: 0.5 }, "temperature", luna)).toBe("effort");
    expect(problemWith({ top_p: 0.5 }, "top_p", luna)).toBe("effort");
  });

  it("always accepts the defaults, which is what a published agent with top_p 0.98 relies on", () => {
    expect(problemWith({ reasoning: { effort: "high" }, temperature: 1, top_p: 0.98 }, "top_p", luna)).toBeNull();
    expect(problemWith({ temperature: 1 }, "temperature", luna)).toBeNull();
    expect(problemWith({ top_p: 1 }, "top_p", luna)).toBe("effort"); // 1 is accepted only under "none"
    expect(problemWith({ top_p: 1 }, "top_p", sol)).toBeNull();
    expect(problemWith({ top_p: 0.5 }, "top_p", sol)).toBe("unsupported");
    expect(problemWith({ temperature: 0.5 }, "temperature", sol)).toBe("unsupported");
  });

  it("flags an effort or verbosity the model does not offer", () => {
    expect(problemWith({ reasoning: { effort: "minimal" } }, "reasoning.effort", luna)).toBe("choice");
    expect(problemWith({ reasoning: { effort: "none" } }, "reasoning.effort", sol)).toBe("choice");
    expect(problemWith({ reasoning: { effort: "max" } }, "reasoning.effort", sol)).toBeNull();
    expect(problemWith({ text: { verbosity: "high" } }, "text.verbosity", { verbosity: ["low"] })).toBe("choice");
  });

  it("never flags a setting that is not set, and enforces nothing without limits or for an unmeasured setting", () => {
    expect(problemWith({}, "temperature", luna)).toBeNull();
    expect(problemWith({ temperature: null, top_p: null }, "top_p", luna)).toBeNull();
    expect(problemWith({ top_p: 1, temperature: 2 }, "top_p", null)).toBeNull();
    expect(problemWith({ top_p: 5 }, "top_p", { reasoning_effort: ["low"] })).toBeNull();
  });
});

describe("limitViolations", () => {
  it("names every setting that breaks the limits, in Chinese for the server's error", () => {
    expect(limitViolations({ reasoning: { effort: "high" }, temperature: 0.5, top_p: 0.5 }, luna, "gpt-6-luna")).toEqual([
      "temperature 只有在 reasoning.effort 為 none 時才能設定",
      "top_p 只有在 reasoning.effort 為 none 時才能設定",
    ]);
    expect(limitViolations({ ...none, temperature: 3 }, luna, "gpt-6-luna")).toEqual(["temperature 必須介於 0 與 2 之間"]);
    expect(limitViolations({ reasoning: { effort: "minimal" }, temperature: 0.5 }, sol, "gpt-6.2-sol")).toEqual([
      "reasoning.effort 只能是 low、medium、high、xhigh、max",
      "gpt-6.2-sol 不支援 temperature",
    ]);
    expect(limitViolations({ ...none, top_p: 0.5 }, luna, "gpt-6-luna")).toEqual([]);
    expect(limitViolations({ top_p: 5 }, null, "anything")).toEqual([]);
  });
});

describe("applyLimits", () => {
  it("lets sampling go when the effort that allowed it is replaced", () => {
    const { settings, changes } = applyLimits({ ...none, temperature: 0.5, top_p: 0.5, reasoning: { effort: "high" } }, luna);
    expect(settings).toMatchObject({ temperature: null, top_p: null, reasoning: { effort: "high" } });
    expect(changes).toEqual([
      { field: "temperature", from: 0.5, to: null },
      { field: "top_p", from: 0.5, to: null },
    ]);
  });

  it("checks the effort first, so a removed effort also takes the sampling it allowed", () => {
    const { settings, changes } = applyLimits({ reasoning: { effort: "none" }, temperature: 0.5, text: { verbosity: "high", other: 1 } }, sol);
    expect(settings).toEqual({ reasoning: null, temperature: null, text: { verbosity: "high", other: 1 } });
    expect(changes.map((c) => c.field)).toEqual(["reasoning.effort", "temperature"]);
  });

  it("moves a number outside the range to the nearest bound while sampling is free", () => {
    expect(applyLimits({ ...none, temperature: 5 }, luna).settings.temperature).toBe(2);
    expect(applyLimits({ ...none, temperature: -1 }, luna).settings.temperature).toBe(0);
  });

  it("leaves settings that already fit, and everything when the model has no limits", () => {
    const fits = { ...none, top_p: 0.5, temperature: 1 };
    expect(applyLimits(fits, luna)).toEqual({ settings: fits, changes: [] });
    const anything = { temperature: 2, top_p: 1 };
    expect(applyLimits(anything, null)).toEqual({ settings: anything, changes: [] });
  });

  it("does not mutate its input", () => {
    const input = { reasoning: { effort: "high" }, top_p: 0.5 };
    applyLimits(input, luna);
    expect(input).toEqual({ reasoning: { effort: "high" }, top_p: 0.5 });
  });
});
