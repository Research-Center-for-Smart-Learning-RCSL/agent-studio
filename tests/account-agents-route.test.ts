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

  it("refuses a bad token before it looks at the body at all", async () => {
    for (const body of ["not json", "{}", "null"]) {
      expect((await call(body, "wrong")).status, body).toBe(401);
    }
    expect(agentsForAccount).not.toHaveBeenCalled();
  });

  it("takes any ID Studio stores, and a field that is null or left out", async () => {
    for (const body of [{ sub: "104857294857204857201" }, { sub: "a.b:c@d" }, { email: "s@example.com", sub: null }, { email: null, sub: "1" }]) {
      expect((await call(body)).status, JSON.stringify(body)).toBe(200);
    }
    expect(agentsForAccount.mock.calls.map(([account]) => account)).toEqual([
      { email: undefined, sub: "104857294857204857201" },
      { email: undefined, sub: "a.b:c@d" },
      { email: "s@example.com", sub: undefined },
      { email: undefined, sub: "1" },
    ]);
  });

  it("refuses a body that is not JSON or names nobody", async () => {
    const bad = [{ sub: "has space" }, { sub: "x".repeat(256) }, { email: "a".repeat(321) }, { email: 5 }, { email: null, sub: null }, { sub: 123 }, []];
    for (const body of ["not json", "{}", JSON.stringify({ email: "" }), "null", ...bad.map((b) => JSON.stringify(b))]) {
      expect((await call(body)).status, body).toBe(400);
    }
    expect(agentsForAccount).not.toHaveBeenCalled();
  });

  it("normalizes the email", async () => {
    await call({ email: "  S1@Example.com " });
    expect(agentsForAccount).toHaveBeenCalledWith({ email: "s1@example.com", sub: undefined });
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
