import { describe, expect, it } from "vitest";
import { canOpenClasses, canOpenRuntimes } from "../src/lib/access";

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

describe("who may open the classes page", () => {
  it("is the same people as the runtimes page: members and administrators, never a bare account", () => {
    for (const isAdmin of [true, false]) {
      for (const isMember of [true, false]) {
        expect(canOpenClasses({ isAdmin, isMember })).toBe(canOpenRuntimes({ isAdmin, isMember }));
      }
    }
    expect(canOpenClasses({ isAdmin: false, isMember: false })).toBe(false);
  });
});
