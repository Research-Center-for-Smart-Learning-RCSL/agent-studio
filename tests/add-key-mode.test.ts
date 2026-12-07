import { describe, expect, it } from "vitest";
import { addKeyTitle } from "../src/lib/add-key-mode";

describe("what the add-key dialog is called", () => {
  const same = (text: string) => text;
  it("says what the key will also create, and keeps the plain name for a key added to a project that exists", () => {
    expect(addKeyTitle("existing", same)).toBe("新增金鑰");
    expect(addKeyTitle("new", same)).toBe("新增金鑰並建立專案");
    expect(addKeyTitle("organization", same)).toBe("新增金鑰並建立組織");
  });

  it("goes through the interface language for every mode", () => {
    const shout = (text: string) => `<${text}>`;
    for (const mode of ["existing", "new", "organization"] as const) expect(addKeyTitle(mode, shout)).toMatch(/^<.+>$/);
  });
});
