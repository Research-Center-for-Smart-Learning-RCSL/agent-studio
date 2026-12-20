import { describe, expect, it } from "vitest";
import { addUp, isPermanentRefusal, parseUsage, usageRequests, type UsageItem } from "../src/lib/class-usage-rules";

const item = (over: Partial<UsageItem> = {}): UsageItem => ({
  account: "sub-a", agent: "agt_1", turns: { text: 2, next_button: 1, touch: 0, attachment: 0, next_step: 4, timeout: 1, start: 1 }, conversations: 2, lastUsed: "2026-12-02T11:00:00.000+08:00", ...over,
});
const s = (rosterId: string, sub: string | null, boundEmail: string | null = sub === null ? null : `${rosterId}@example.com`) => ({ rosterId, studentNo: rosterId, name: `Student ${rosterId}`, boundEmail, boundSub: sub });

describe("Logs' answer", () => {
  const good = { items: [{ account: "a", agent: "g", turns: { text: 1 }, conversations: 1, last_used: "2026-12-02T11:00:00.000+08:00" }, { account: "b", agent: "g", turns: {}, conversations: 0, last_used: null }] };

  it("is read into items, with the last use as given", () => {
    expect(parseUsage(good)).toEqual([
      { account: "a", agent: "g", turns: { text: 1 }, conversations: 1, lastUsed: "2026-12-02T11:00:00.000+08:00" },
      { account: "b", agent: "g", turns: {}, conversations: 0, lastUsed: null },
    ]);
    expect(parseUsage({ items: [] })).toEqual([]);
  });

  it("is refused whole when any part is not what it says, rather than shown as a count", () => {
    const one = (over: Record<string, unknown>) => ({ items: [{ ...good.items[0], ...over }] });
    for (const bad of [
      null, [], "x", 5, {}, { items: "x" }, { items: [null] }, { items: [5] },
      one({ account: 5 }), one({ agent: null }), one({ turns: null }), one({ turns: "x" }), one({ turns: { text: -1 } }), one({ turns: { text: 1.5 } }), one({ turns: { text: "1" } }),
      one({ conversations: -1 }), one({ conversations: 1.5 }), one({ conversations: "2" }), one({ conversations: undefined }),
      one({ last_used: "2026-12-02T11:00:00Z" }), one({ last_used: "2026-12-02T11:00:00.000+09:00" }), one({ last_used: "2026-12-02T11:00:00.000-08:00" }), one({ last_used: "2026-12-02" }), one({ last_used: 5 }), one({ last_used: undefined }),
      { items: [good.items[0], { account: "b" }] },
    ]) {
      expect(parseUsage(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("adding up a class", () => {
  const classAgents = new Set(["agt_1"]);
  const own = new Map([["s2", new Set(["agt_own"])]]);

  it("counts a student's account on the class's agents, by the four kinds a student chooses and no others", () => {
    const [row] = addUp([s("s1", "sub-a")], classAgents, own, [item()]);
    const figures = { byKind: { text: 2, next_button: 1, touch: 0, attachment: 0 }, conversations: 2, lastUsed: "2026-12-02" };
    expect(row).toEqual({ rosterId: "s1", studentNo: "s1", name: "Student s1", state: "ready", ...figures, byAgent: { agt_1: figures } });
  });

  it("counts an agent given to one student for that student only", () => {
    const items = [item({ account: "sub-a", agent: "agt_own", conversations: 5 }), item({ account: "sub-b", agent: "agt_own", conversations: 7 })];
    const [one, two] = addUp([s("s1", "sub-a"), s("s2", "sub-b")], classAgents, own, items);
    expect(one.conversations).toBe(0);
    expect(one.byKind).toEqual({ text: 0, next_button: 0, touch: 0, attachment: 0 });
    expect(two.conversations).toBe(7);
  });

  it("adds a student's agents together, and takes the latest day", () => {
    const items = [
      item({ account: "sub-b", agent: "agt_1", conversations: 1, lastUsed: "2026-12-05T01:00:00.000+08:00", turns: { text: 1 } }),
      item({ account: "sub-b", agent: "agt_own", conversations: 2, lastUsed: "2026-12-03T23:59:59.999+08:00", turns: { text: 3, touch: 1 } }),
    ];
    const [row] = addUp([s("s2", "sub-b")], classAgents, own, items);
    expect(row).toMatchObject({ conversations: 3, lastUsed: "2026-12-05", byKind: { text: 4, next_button: 0, touch: 1, attachment: 0 } });
    // The order Logs lists them in does not change the answer.
    expect(addUp([s("s2", "sub-b")], classAgents, own, [...items].reverse())[0].lastUsed).toBe("2026-12-05");
  });

  it("keeps a day as the Taipei day it was written in, not the one it is in UTC", () => {
    expect(addUp([s("s1", "sub-a")], classAgents, own, [item({ lastUsed: "2026-12-02T00:30:00.000+08:00" })])[0].lastUsed).toBe("2026-12-02");
  });

  it("has no last use when only turns that no kind counts were found", () => {
    expect(addUp([s("s1", "sub-a")], classAgents, own, [item({ lastUsed: null, conversations: 0 })])[0]).toMatchObject({ conversations: 0, lastUsed: null });
  });

  it("ignores accounts that are not students of the class and agents the student was not given", () => {
    const rows = addUp([s("s1", "sub-a")], classAgents, own, [item({ account: "sub-z" }), item({ agent: "agt_other" })]);
    expect(rows[0]).toMatchObject({ conversations: 0, lastUsed: null });
  });

  it("gives a student who is not bound, or has no account id, no figures even when an account of that name is in the answer", () => {
    const rows = addUp([s("u1", null, null), s("u2", null, "u2@example.com"), s("u3", "sub-a", null)], classAgents, own, [item({ account: "sub-a" }), item({ account: "null" })]);
    expect(rows.map((r) => [r.state, r.conversations, r.byKind.text])).toEqual([["unbound", 0, 0], ["noAccount", 0, 0], ["unbound", 0, 0]]);
  });

  it("keeps the roster's order and every student", () => {
    const rows = addUp([s("b", "sub-b"), s("a", "sub-a"), s("c", null)], classAgents, own, []);
    expect(rows.map((r) => r.rosterId)).toEqual(["b", "a", "c"]);
  });
});

describe("the requests that ask Logs about every account and agent", () => {
  const names = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

  it("is one request while both lists fit", () => {
    expect(usageRequests(names(1000, "a"), names(1000, "g"))).toHaveLength(1);
    expect(usageRequests(names(1, "a"), names(1, "g"))).toEqual([{ accounts: ["a0"], agents: ["g0"] }]);
  });

  it("splits at a thousand, so that Logs accepts each one", () => {
    const requests = usageRequests(names(1001, "a"), names(1000, "g"));
    expect(requests?.map((r) => [r.accounts.length, r.agents.length])).toEqual([[1000, 1000], [1, 1000]]);
    const both = usageRequests(names(2050, "a"), names(1100, "g"));
    expect(both).toHaveLength(6);
    expect(Math.max(...(both ?? []).map((r) => Math.max(r.accounts.length, r.agents.length)))).toBe(1000);
  });

  it("meets every account with every agent exactly once, so no figure is added twice", () => {
    const accounts = names(2500, "a");
    const agents = names(2100, "g");
    const requests = usageRequests(accounts, agents) ?? [];
    // Samples at the edges of the chunks: the requests that hold one account, put together, hold every agent once.
    for (const a of ["a0", "a999", "a1000", "a1999", "a2000", "a2499"]) {
      const held = requests.filter((r) => r.accounts.includes(a)).flatMap((r) => r.agents);
      expect(held.slice().sort(), a).toEqual(agents.slice().sort());
    }
    for (const g of ["g0", "g999", "g1000", "g1999", "g2000", "g2099"]) {
      const held = requests.filter((r) => r.agents.includes(g)).flatMap((r) => r.accounts);
      expect(held.slice().sort(), g).toEqual(accounts.slice().sort());
    }
  });

  it("gives up on a class that would take more than sixteen requests", () => {
    expect(usageRequests(names(4000, "a"), names(4000, "g"))).toHaveLength(16);
    expect(usageRequests(names(4001, "a"), names(4000, "g"))).toBeNull();
    // The edge itself, where the number of requests is not a product of two even sizes.
    expect(usageRequests(names(16_000, "a"), names(1, "g"))).toHaveLength(16);
    expect(usageRequests(names(16_001, "a"), names(1, "g"))).toBeNull();
    expect(usageRequests(names(1, "a"), names(16_001, "g"))).toBeNull();
  });
});

describe("what a status from Logs says", () => {
  it("blames the request for a client error, and not for slowness or Logs failing", () => {
    for (const status of [400, 401, 403, 404, 405, 413, 422]) expect(isPermanentRefusal(status), String(status)).toBe(true);
    for (const status of [408, 429, 500, 502, 503, 504, 200, 302]) expect(isPermanentRefusal(status), String(status)).toBe(false);
  });
});
