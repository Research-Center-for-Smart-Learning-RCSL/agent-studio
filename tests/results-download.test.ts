import { describe, expect, it } from "vitest";
import { fetchResults } from "../src/lib/results-download";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const respond = (status: number, headers: Record<string, string> = {}, body = "x") => (async () => new Response(body, { status, headers })) as unknown as typeof fetch;

describe("fetching the results file", () => {
  it("returns the file and the name the server gave it, decoded", async () => {
    const result = await fetchResults("/r", respond(200, { "content-type": XLSX, "content-disposition": `attachment; filename="class-results.xlsx"; filename*=UTF-8''%E9%80%9A%E8%AD%98%20A_%E6%88%90%E6%9E%9C.xlsx` }, "bytes"));
    expect(result).toMatchObject({ ok: true, fileName: "通識 A_成果.xlsx" });
    if (result.ok) expect(await result.blob.text()).toBe("bytes");
  });

  it("falls back to a plain name when the header has none or one that cannot be decoded", async () => {
    expect(await fetchResults("/r", respond(200, { "content-type": XLSX }))).toMatchObject({ ok: true, fileName: "class-results.xlsx" });
    expect(await fetchResults("/r", respond(200, { "content-type": XLSX, "content-disposition": "attachment; filename*=UTF-8''%E9%80" }))).toMatchObject({ fileName: "class-results.xlsx" });
  });

  it("names each refusal, so the page can say it in the teacher's words", async () => {
    const reason = async (status: number) => (await fetchResults("/r", respond(status, { "content-type": "application/json" }))) as { ok: false; reason: string };
    expect(await reason(401)).toEqual({ ok: false, reason: "signedOut" });
    expect(await reason(403)).toEqual({ ok: false, reason: "blocked" });
    expect(await reason(404)).toEqual({ ok: false, reason: "notFound" });
    expect(await reason(400)).toEqual({ ok: false, reason: "badAgent" });
    expect(await reason(503)).toEqual({ ok: false, reason: "away" });
    expect(await reason(500)).toEqual({ ok: false, reason: "failed" });
    expect(await reason(302)).toEqual({ ok: false, reason: "failed" });
  });

  it("does not take a 200 that is not a spreadsheet, such as a proxy's sign-in page, for the file", async () => {
    expect(await fetchResults("/r", respond(200, { "content-type": "text/html" }, "<html>"))).toEqual({ ok: false, reason: "failed" });
    expect(await fetchResults("/r", respond(200))).toEqual({ ok: false, reason: "failed" });
  });

  it("reports a network failure or a body that cannot be read, and sends the cookie only to this origin without caching", async () => {
    expect(await fetchResults("/r", (async () => { throw new TypeError("network"); }) as unknown as typeof fetch)).toEqual({ ok: false, reason: "failed" });
    const broken = (async () => ({ status: 200, ok: true, headers: new Headers({ "content-type": XLSX }), blob: async () => { throw new Error("cut"); } })) as unknown as typeof fetch;
    expect(await fetchResults("/r", broken)).toEqual({ ok: false, reason: "failed" });
    let seen: RequestInit | undefined;
    await fetchResults("/r", (async (_url: unknown, init?: RequestInit) => { seen = init; return new Response("x", { status: 200, headers: { "content-type": XLSX } }); }) as unknown as typeof fetch);
    expect(seen).toMatchObject({ credentials: "same-origin", cache: "no-store" });
  });
});
