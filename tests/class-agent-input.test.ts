import { describe, expect, it } from "vitest";
import dictionary from "../src/lib/i18n-dictionary.json";
import { AGENT_PROBLEMS, agentIdSchema } from "../src/lib/class-agent-input";

describe("agent id input", () => {
  it("trims, and takes both id shapes", () => {
    expect(agentIdSchema.parse("  pmpt_abc ")).toBe("pmpt_abc");
    expect(agentIdSchema.parse("agt_123")).toBe("agt_123");
  });

  it("refuses an empty, a blank and an oversized id, and anything that is not text", () => {
    for (const bad of ["", "   ", "x".repeat(101), null, undefined, 5, {}]) expect(agentIdSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it("has an English and a Polish translation for every message the teacher can be shown", () => {
    for (const locale of ["en", "pl"] as const) {
      const entries = dictionary[locale] as Record<string, string>;
      for (const message of Object.values(AGENT_PROBLEMS)) expect(entries[message], `${locale}: ${message}`).toBeTruthy();
    }
  });
});
