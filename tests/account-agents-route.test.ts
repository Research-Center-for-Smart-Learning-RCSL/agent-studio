import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { agentsForAccount } = vi.hoisted(() => ({ agentsForAccount: vi.fn() }));
vi.mock("../src/lib/account-agents", () => ({ agentsForAccount }));

import { POST } from "../src/app/api/runtime/v1/accounts/agents/route";

const call = (body: unknown, token: string | null = "runtime-secret") =>
  POST(
    new Request("http://studio.test/api/runtime/v1/accounts/agents", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: `Bearer ${token}` }) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    {} as never,
  );

describe("POST /api/runtime/v1/accounts/agents", () => {
  beforeEach(() => {
    process.env.RUNTIME_TOKEN = "runtime-secret";
    agentsForAccount.mockReset().mockResolvedValue({ restricted: false });
  });

  it("refuses a missing or wrong token before looking at the body or the database", async () => {
    for (const token of [null, "wrong", "runtime-secre", "runtime-secret-"]) {
      const response = await call({ email: "s@example.com" }, token);
      expect(response.status, String(token)).toBe(401);
    }
    expect(agentsForAccount).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON or names nobody", async () => {
    for (const body of ["not json", "{}", JSON.stringify({ email: "" }), "null"]) {
      expect((await call(body)).status, body).toBe(400);
    }
    expect(agentsForAccount).not.toHaveBeenCalled();
  });

  it("answers with the lookup, uncached, and passes the account on normalized", async () => {
    agentsForAccount.mockResolvedValue({ restricted: true, agents: [{ id: "a", name: "A", organization: "O", project: "P" }] });
    const response = await call({ email: "S@Example.com", sub: "123" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ restricted: true, agents: [{ id: "a", name: "A", organization: "O", project: "P" }] });
    expect(agentsForAccount).toHaveBeenCalledWith({ email: "s@example.com", sub: "123" });
  });
});
