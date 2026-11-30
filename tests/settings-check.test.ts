import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/env", () => ({ env: { backendApi: "http://backend:8003", runtimeToken: "token" } }));

import { interpretCheck } from "../src/lib/settings-check-result";
import { checkSettings, checkedSettings } from "../src/lib/settings-check";

describe("interpretCheck", () => {
  it("accepts an ok answer", () => {
    expect(interpretCheck(200, { ok: true })).toEqual({ state: "ok" });
  });

  it("treats an answer from OpenAI with a status as a verdict on the settings", () => {
    expect(interpretCheck(200, { ok: false, status: 400, param: "top_p", message: "Unsupported parameter: 'top_p'" }))
      .toEqual({ state: "refused", message: "Unsupported parameter: 'top_p'" });
  });

  it("still names the refusal when OpenAI gave no message", () => {
    expect(interpretCheck(200, { ok: false, status: 400, param: "top_p" })).toEqual({ state: "refused", message: "OpenAI answered 400 (top_p)." });
    expect(interpretCheck(200, { ok: false, status: 404 }).state).toBe("refused");
  });

  it("does not blame the settings for a rejected key, a limit or a provider outage", () => {
    expect(interpretCheck(200, { ok: false, status: 401 })).toEqual({ state: "unavailable", message: "OpenAI answered 401." });
    expect(interpretCheck(200, { ok: false, status: 429, message: "Rate limit reached" })).toEqual({ state: "unavailable", message: "Rate limit reached" });
    expect(interpretCheck(200, { ok: false, status: 503 }).state).toBe("unavailable");
  });

  it("does not blame the settings when OpenAI could not be reached", () => {
    expect(interpretCheck(200, { ok: false, message: "Could not reach OpenAI." })).toEqual({ state: "unavailable", message: "Could not reach OpenAI." });
  });

  it("does not blame the settings when the backend itself refused or failed", () => {
    expect(interpretCheck(401, { error: "unauthorized" })).toEqual({ state: "unavailable", message: "unauthorized" });
    expect(interpretCheck(404, { error: "The project does not have a managed OpenAI key." }).state).toBe("unavailable");
    expect(interpretCheck(502, null)).toEqual({ state: "unavailable", message: "The backend answered 502." });
    expect(interpretCheck(200, "garbage").state).toBe("unavailable");
  });
});

describe("checkedSettings", () => {
  it("sends the model and the settings OpenAI can refuse, and nothing else", () => {
    expect(checkedSettings("gpt-6-luna", {
      top_p: 1, temperature: null, reasoning: { effort: "low" }, max_output_tokens: 99, tool_choice: "auto", parallel_tool_calls: true,
    })).toEqual({ model: "gpt-6-luna", top_p: 1, reasoning: { effort: "low" } });
  });
});

describe("checkSettings", () => {
  it("posts to the backend with the runtime token and reads the verdict", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: false, status: 400, param: "top_p", message: "nope" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await checkSettings("Org", "Proj", "gpt-6-luna", { top_p: 1 });
    expect(result).toEqual({ state: "refused", message: "nope" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://backend:8003/api/studio/check-settings");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer token");
    expect(JSON.parse(init.body as string)).toEqual({ organization: "Org", project: "Proj", settings: { model: "gpt-6-luna", top_p: 1 } });
  });

  it("reports an unreachable backend as unavailable instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    expect((await checkSettings("O", "P", "m", {})).state).toBe("unavailable");
  });
});
