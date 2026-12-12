import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let signedIn: { email: string; isAdmin: boolean; isMember: boolean } | null;
vi.mock("../src/lib/authz", async () => {
  const { ForbiddenError } = await import("../src/lib/forbidden");
  return { ForbiddenError, requireUser: async () => { if (!signedIn) throw new ForbiddenError(); return signedIn; } };
});
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));
const assignAgent = vi.fn();
const unassignAgent = vi.fn();
const assignStudentAgents = vi.fn();
const unassignStudentAgents = vi.fn();
vi.mock("../src/lib/class-student-agents", () => ({
  assignStudentAgents: (...args: unknown[]) => assignStudentAgents(...args),
  unassignStudentAgents: (...args: unknown[]) => unassignStudentAgents(...args),
}));
vi.mock("../src/lib/class-agents", () => ({
  assignAgent: (...args: unknown[]) => assignAgent(...args),
  unassignAgent: (...args: unknown[]) => unassignAgent(...args),
}));

const { assignAgentAction, unassignAgentAction, assignStudentAgentsAction, unassignStudentAgentsAction } = await import("../src/app/(app)/classes/[id]/agent-actions");

const id = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
  signedIn = { email: "t@example.test", isAdmin: false, isMember: true };
  for (const fn of [assignAgent, unassignAgent, assignStudentAgents, unassignStudentAgents, revalidatePath]) fn.mockReset();
  assignStudentAgents.mockResolvedValue({ added: 1 });
  unassignStudentAgents.mockResolvedValue({ removed: 1 });
  assignAgent.mockResolvedValue({ added: true });
  unassignAgent.mockResolvedValue({ removed: true });
});

describe("class agent actions", () => {
  const attempts: [string, () => Promise<{ ok: boolean; error?: string }>][] = [
    ["assignAgentAction", () => assignAgentAction(id, "agt_1")],
    ["unassignAgentAction", () => unassignAgentAction(id, "agt_1")],
    ["assignStudentAgentsAction", () => assignStudentAgentsAction(id, [id], "agt_1")],
    ["unassignStudentAgentsAction", () => unassignStudentAgentsAction(id, [id], "agt_1")],
  ];

  for (const [name, run] of attempts) {
    it(`${name} refuses someone who is not signed in, and someone with no membership, before touching a class`, async () => {
      signedIn = null;
      expect(await run()).toEqual({ ok: false, error: "沒有權限" });
      signedIn = { email: "student@example.test", isAdmin: false, isMember: false };
      expect(await run()).toEqual({ ok: false, error: "沒有權限" });
      expect(assignAgent).not.toHaveBeenCalled();
      expect(unassignAgent).not.toHaveBeenCalled();
      expect(assignStudentAgents).not.toHaveBeenCalled();
      expect(unassignStudentAgents).not.toHaveBeenCalled();
    });

    it(`${name} lets an administrator with no membership through, and refreshes the class and the list`, async () => {
      signedIn = { email: "a@example.test", isAdmin: true, isMember: false };
      expect((await run()).ok).toBe(true);
      expect(revalidatePath).toHaveBeenCalledWith(`/classes/${id}`);
      expect(revalidatePath).toHaveBeenCalledWith("/classes");
    });
  }

  it("refuses a class id that is not a uuid without calling the library", async () => {
    for (const bad of ["x", "", "1; drop table classes", `${id}0`]) {
      expect((await assignAgentAction(bad, "agt_1")).ok, bad).toBe(false);
      expect((await unassignAgentAction(bad, "agt_1")).ok, bad).toBe(false);
    }
    expect(assignAgent).not.toHaveBeenCalled();
    expect(unassignAgent).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hands the library the class and the agent id, and turns a non-string agent id into text", async () => {
    await assignAgentAction(id, "agt_1");
    expect(assignAgent).toHaveBeenCalledWith(signedIn, id, "agt_1");
    await assignAgentAction(id, { toString: () => "x" } as never);
    await unassignAgentAction(id, ["agt_1"] as never);
    expect([assignAgent.mock.calls[1][2], unassignAgent.mock.calls[0][2]].map((v) => typeof v)).toEqual(["string", "string"]);
  });

  it("hands the student actions a plain list of text ids, and an empty one when what came is not a list", async () => {
    await assignStudentAgentsAction(id, [id, 5 as never], "agt_1");
    expect(assignStudentAgents).toHaveBeenLastCalledWith(signedIn, id, [id, "5"], "agt_1");
    await unassignStudentAgentsAction(id, "not a list" as never, "agt_1");
    expect(unassignStudentAgents).toHaveBeenLastCalledWith(signedIn, id, [], "agt_1");
    await assignStudentAgentsAction(id, null as never, "agt_1");
    expect(assignStudentAgents).toHaveBeenLastCalledWith(signedIn, id, [], "agt_1");
  });

  it("refuses a class id that is not a uuid in the student actions too", async () => {
    expect((await assignStudentAgentsAction("x", [id], "agt_1")).ok).toBe(false);
    expect((await unassignStudentAgentsAction("x", [id], "agt_1")).ok).toBe(false);
    expect(assignStudentAgents).not.toHaveBeenCalled();
    expect(unassignStudentAgents).not.toHaveBeenCalled();
  });

  it("answers a refusal from the library with its message, and refreshes nothing", async () => {
    assignAgent.mockRejectedValue(new Error("找不到這個 Agent，或它還不能指派給班級"));
    expect(await assignAgentAction(id, "agt_1")).toEqual({ ok: false, error: "找不到這個 Agent，或它還不能指派給班級" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
