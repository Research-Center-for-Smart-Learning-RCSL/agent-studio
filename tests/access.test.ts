import { describe, expect, it } from "vitest";
import { canOpenRuntimes } from "../src/lib/access";

describe("who may open the runtimes page", () => {
  it("lets in an administrator and anyone added to an organization or a project", () => {
    expect(canOpenRuntimes({ isAdmin: true, isMember: false })).toBe(true);
    expect(canOpenRuntimes({ isAdmin: false, isMember: true })).toBe(true);
    expect(canOpenRuntimes({ isAdmin: true, isMember: true })).toBe(true);
  });

  it("keeps out an account nobody has added anywhere", () => {
    expect(canOpenRuntimes({ isAdmin: false, isMember: false })).toBe(false);
  });
});
