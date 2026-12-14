import { describe, expect, it } from "vitest";
import { deriveInviteCode, hashInviteCode, INVITE_CODE_PATTERN, newInviteCode, unissuedInviteHash } from "../src/lib/invite-code";
import { inviteCsv } from "../src/lib/roster-csv";

describe("invite codes", () => {
  it("makes codes that match the pattern and never repeat", () => {
    const codes = new Set(Array.from({ length: 2000 }, newInviteCode));
    expect(codes.size).toBe(2000);
    for (const code of codes) expect(code).toMatch(INVITE_CODE_PATTERN);
  });

  it("rejects what is not a code before anything is hashed or looked up", () => {
    for (const bad of ["", "short", "a".repeat(21), "a".repeat(23), `${"a".repeat(21)}+`, `${"a".repeat(21)} `, `${"a".repeat(21)}/`, "../".repeat(8)]) {
      expect(INVITE_CODE_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it("hashes to a fixed SHA-256 and a row nobody has the code of matches no code", () => {
    expect(hashInviteCode("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(unissuedInviteHash()).toMatch(/^[0-9a-f]{64}$/);
    expect(unissuedInviteHash()).not.toBe(unissuedInviteHash());
  });
});

describe("inviteCsv", () => {
  const invites = [{ studentNo: "1", name: "王小明", code: "A".repeat(22) }];

  it("has a byte order mark, CRLF, the header and a link built from the origin", () => {
    expect(inviteCsv(invites, "https://studio.rcsl.online")).toBe(`﻿學號,姓名,邀請連結\r\n1,王小明,https://studio.rcsl.online/join/${"A".repeat(22)}\r\n`);
  });

  it("keeps a spreadsheet from running a name as a formula, and quotes what needs it", () => {
    const csv = inviteCsv([{ studentNo: "2", name: '=HYPERLINK("x")', code: "B".repeat(22) }, { studentNo: "3", name: "Lee, Ann", code: "C".repeat(22) }], "https://s");
    expect(csv).toContain(`2,"'=HYPERLINK(""x"")",https://s/join/`);
    expect(csv).toContain('3,"Lee, Ann",https://s/join/');
  });

  it("is only the header for no links", () => {
    expect(inviteCsv([], "https://s")).toBe("﻿學號,姓名,邀請連結\r\n");
  });

  describe("a code worked out from the row", () => {
    const key = Buffer.alloc(32, 3).toString("base64");
    const id = "5f0c3e1a-7d3b-4f1e-9a52-0c1d2e3f4a5b";

    it("matches the pattern, is the same every time, and differs by row, generation and key", () => {
      const code = deriveInviteCode(key, id, 1);
      expect(code).toMatch(INVITE_CODE_PATTERN);
      expect(deriveInviteCode(key, id, 1)).toBe(code);
      expect(deriveInviteCode(key, id, 2)).not.toBe(code);
      expect(deriveInviteCode(key, "5f0c3e1a-7d3b-4f1e-9a52-0c1d2e3f4a5c", 1)).not.toBe(code);
      expect(deriveInviteCode(Buffer.alloc(32, 4).toString("base64"), id, 1)).not.toBe(code);
    });

    it("does not repeat across many rows", () => {
      const codes = new Set(Array.from({ length: 2000 }, (_, i) => deriveInviteCode(key, `row-${i}`, 1)));
      expect(codes.size).toBe(2000);
    });
  });
});
