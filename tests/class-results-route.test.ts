import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const getCurrentUser = vi.fn();
vi.mock("../src/lib/authz", () => ({ getCurrentUser: () => getCurrentUser() }));
const exportClassResults = vi.fn();
vi.mock("../src/lib/class-export", () => ({ exportClassResults: (...args: unknown[]) => exportClassResults(...args) }));
vi.mock("../src/lib/i18n-server", () => ({ getTranslator: async () => (key: string) => key }));

import { GET, HEAD, OPTIONS } from "../src/app/api/classes/[id]/results/route";

const member = { email: "t@example.com", isAdmin: false, isMember: true };
const call = (id = "c1") => GET(new Request(`http://studio.test/api/classes/${id}/results`), { params: Promise.resolve({ id }) } as never);

beforeEach(() => {
  getCurrentUser.mockReset().mockResolvedValue(member);
  exportClassResults.mockReset().mockResolvedValue({ status: "ok", bytes: new Uint8Array([80, 75, 3, 4]), fileName: "x.xlsx" });
});

it("allows only download requests to generate a report", () => {
  const head = HEAD();
  const options = OPTIONS();
  expect(head.status).toBe(405);
  expect(head.body).toBeNull();
  expect(head.headers.get("allow")).toBe("GET, OPTIONS");
  expect(options.status).toBe(204);
  expect(options.headers.get("allow")).toBe("GET, OPTIONS");
  expect(getCurrentUser).not.toHaveBeenCalled();
  expect(exportClassResults).not.toHaveBeenCalled();
});

describe("GET /api/classes/[id]/results", () => {
  it("refuses a request another site started before it reads anything, even from a signed-out browser", async () => {
    for (const site of ["cross-site", "same-site"]) {
      getCurrentUser.mockClear();
      const response = await GET(new Request("http://studio.test/api/classes/c1/results", { headers: { "sec-fetch-site": site } }), { params: Promise.resolve({ id: "c1" }) } as never);
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(getCurrentUser).not.toHaveBeenCalled();
    }
    expect(exportClassResults).not.toHaveBeenCalled();
  });

  it("serves the page's own request and a direct visit", async () => {
    for (const site of ["same-origin", "none"]) {
      const response = await GET(new Request("http://studio.test/api/classes/c1/results", { headers: { "sec-fetch-site": site } }), { params: Promise.resolve({ id: "c1" }) } as never);
      expect(response.status).toBe(200);
    }
  });

  it("asks a person who is not signed in to sign in, and exports nothing", async () => {
    getCurrentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    expect(exportClassResults).not.toHaveBeenCalled();
  });

  it("answers someone with no access to classes as for a class that does not exist, without looking", async () => {
    getCurrentUser.mockResolvedValue({ email: "x@example.com", isAdmin: false, isMember: false });
    expect((await call()).status).toBe(404);
    expect(exportClassResults).not.toHaveBeenCalled();
  });

  it("answers a class the person does not teach with the same 404", async () => {
    exportClassResults.mockResolvedValue({ status: "notFound" });
    const response = await call("someone-elses");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(exportClassResults).toHaveBeenCalledWith(member, "someone-elses", expect.any(Function), { agentId: null });
  });

  it("passes the agent the address names, and refuses one the class does not have with a 400 and no file", async () => {
    await GET(new Request("http://studio.test/api/classes/c1/results?agent=pmpt_x"), { params: Promise.resolve({ id: "c1" }) } as never);
    expect(exportClassResults).toHaveBeenLastCalledWith(member, "c1", expect.any(Function), { agentId: "pmpt_x" });
    await GET(new Request("http://studio.test/api/classes/c1/results?agent="), { params: Promise.resolve({ id: "c1" }) } as never);
    expect(exportClassResults).toHaveBeenLastCalledWith(member, "c1", expect.any(Function), { agentId: null });
    await GET(new Request("http://studio.test/api/classes/c1/results?view=matrix&agent=pmpt_x"), { params: Promise.resolve({ id: "c1" }) } as never);
    expect(exportClassResults).toHaveBeenLastCalledWith(member, "c1", expect.any(Function), { matrix: true });
    exportClassResults.mockResolvedValue({ status: "badAgent" });
    const response = await call();
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).not.toContain("spreadsheet");
  });

  it("says Logs is away with a 503 and sends no file", async () => {
    for (const reason of ["unconfigured", "unavailable", "tooLarge"]) {
      exportClassResults.mockResolvedValue({ status: "unavailable", reason });
      const response = await call();
      expect(response.status).toBe(503);
      expect(response.headers.get("content-type")).not.toContain("spreadsheet");
    }
  });

  it("sends the file as a download that is never stored or sniffed", async () => {
    const response = await call();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([80, 75, 3, 4]);
  });

  it("names the file in UTF-8, with every character a header cannot carry escaped", async () => {
    exportClassResults.mockResolvedValue({ status: "ok", bytes: new Uint8Array(), fileName: "通識 A (班)'*_成果.xlsx" });
    const disposition = (await call()).headers.get("content-disposition")!;
    expect(disposition).toMatch(/^attachment; filename="class-results\.xlsx"; filename\*=UTF-8''/);
    const encoded = disposition.split("filename*=UTF-8''")[1];
    expect(encoded).toMatch(/^[A-Za-z0-9%._-]+$/);
    expect(decodeURIComponent(encoded)).toBe("通識 A (班)'*_成果.xlsx");
  });
});
