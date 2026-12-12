import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { runAction } = await import("../src/lib/run-action");
const { ForbiddenError } = await import("../src/lib/forbidden");
const { default: dictionary } = await import("../src/lib/i18n-dictionary.json");

describe("runAction", () => {
  it("returns the data of a call that works", async () => {
    expect(await runAction("t", async () => 5)).toEqual({ ok: true, data: 5 });
  });

  it("answers a refusal with the fixed message", async () => {
    expect(await runAction("t", async () => { throw new ForbiddenError(); })).toEqual({ ok: false, error: "沒有權限" });
  });

  it("returns the message of an ordinary error", async () => {
    expect(await runAction("t", async () => { throw new Error("班級已封存，不能修改名單"); })).toEqual({ ok: false, error: "班級已封存，不能修改名單" });
  });

  it("does not hand the SQL and the typed values of a database error to the caller", async () => {
    // The shape drizzle gives: the message holds the statement and every parameter.
    const failed = Object.assign(new Error('Failed query: insert into "roster" (name) values ($1)\nparams: Alice Secret'), { query: "insert", params: ["Alice Secret"] });
    const result = await runAction("t", async () => { throw failed; });
    expect(result).toEqual({ ok: false, error: "資料庫發生錯誤，請稍後再試" });
    expect(JSON.stringify(result)).not.toContain("Alice");
    expect(Object.keys(dictionary.en)).toContain("資料庫發生錯誤，請稍後再試");
  });

  it("lets redirect and notFound through", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT" });
    await expect(runAction("t", async () => { throw redirect; })).rejects.toBe(redirect);
  });
});
