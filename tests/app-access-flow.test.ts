import { describe, expect, it, vi } from "vitest";
import { submitChoice } from "../src/lib/app-access-flow";

describe("choosing how to appear in the chat app", () => {
  it("saves nothing when the choice is the one already shown", async () => {
    const save = vi.fn();
    expect(await submitChoice("full", "full", save)).toEqual({ kind: "none" });
    expect(await submitChoice("class", "class", save)).toEqual({ kind: "none" });
    expect(save).not.toHaveBeenCalled();
  });

  it("saves the other one and reports it as the one in force", async () => {
    const save = vi.fn().mockResolvedValue({ ok: true });
    expect(await submitChoice("full", "class", save)).toEqual({ kind: "saved", mode: "class" });
    expect(await submitChoice("class", "full", save)).toEqual({ kind: "saved", mode: "full" });
    expect(save.mock.calls).toEqual([["class"], ["full"]]);
  });

  it("reports the reason and keeps what was shown when the server refuses", async () => {
    const save = vi.fn().mockResolvedValue({ ok: false, error: "沒有權限" });
    expect(await submitChoice("full", "class", save)).toEqual({ kind: "failed", error: "沒有權限" });
  });
});
