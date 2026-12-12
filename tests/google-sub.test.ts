import { describe, expect, it } from "vitest";
import { googleSubOf } from "../src/lib/google-sub";

describe("googleSubOf", () => {
  it("returns the account ID of a Google profile", () => {
    expect(googleSubOf({ sub: "112233445566778899001" })).toBe("112233445566778899001");
  });

  it("returns null when the profile has no usable ID", () => {
    for (const profile of [undefined, null, {}, { sub: "" }, { sub: 42 }, { sub: "has space" }, { sub: "x".repeat(256) }]) {
      expect(googleSubOf(profile as never), JSON.stringify(profile)).toBeNull();
    }
  });
});
