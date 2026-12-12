import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
let signedIn: { email: string; isAdmin: boolean; isMember: boolean } | null;
vi.mock("../src/lib/authz", async () => {
  const { ForbiddenError } = await import("../src/lib/forbidden");
  return { ForbiddenError, requireUser: async () => { if (!signedIn) throw new ForbiddenError(); return signedIn; } };
});
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...args: unknown[]) => revalidatePath(...args) }));
const updateClassSettings = vi.fn();
const resetClassCode = vi.fn();
const setClassArchived = vi.fn();
vi.mock("../src/lib/class-admin", () => ({
  updateClassSettings: (...args: unknown[]) => updateClassSettings(...args),
  resetClassCode: (...args: unknown[]) => resetClassCode(...args),
  setClassArchived: (...args: unknown[]) => setClassArchived(...args),
}));

const addTeacher = vi.fn();
const removeTeacher = vi.fn();
vi.mock("../src/lib/class-teachers", () => ({
  addTeacher: (...args: unknown[]) => addTeacher(...args),
  removeTeacher: (...args: unknown[]) => removeTeacher(...args),
}));

const { saveSettingsAction, resetClassCodeAction, archiveClassAction, addTeacherAction, removeTeacherAction } = await import("../src/app/(app)/classes/[id]/settings-actions");

const id = "11111111-1111-4111-8111-111111111111";
const input = { name: " Section A ", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["timeout", "text"] };
const calls = () => [updateClassSettings, resetClassCode, setClassArchived, addTeacher, removeTeacher].reduce((n, fn) => n + fn.mock.calls.length, 0);

beforeEach(() => {
  signedIn = { email: "t@example.test", isAdmin: false, isMember: true };
  for (const fn of [updateClassSettings, resetClassCode, setClassArchived, addTeacher, removeTeacher, revalidatePath]) fn.mockReset();
  addTeacher.mockResolvedValue({ added: true, email: "b@example.test" });
  removeTeacher.mockResolvedValue({ removed: true });
  updateClassSettings.mockResolvedValue({ changed: ["name"] });
  resetClassCode.mockResolvedValue({ classCode: "NEW234" });
  setClassArchived.mockResolvedValue({ changed: true });
});

describe("class settings actions", () => {
  const attempts: [string, () => Promise<{ ok: boolean; error?: string }>][] = [
    ["saveSettingsAction", () => saveSettingsAction(id, input)],
    ["resetClassCodeAction", () => resetClassCodeAction(id)],
    ["archiveClassAction", () => archiveClassAction(id, true)],
    ["addTeacherAction", () => addTeacherAction(id, "b@example.test")],
    ["removeTeacherAction", () => removeTeacherAction(id, "b@example.test")],
  ];

  for (const [name, run] of attempts) {
    it(`${name} refuses someone who is not signed in, and someone with no membership, before touching a class`, async () => {
      signedIn = null;
      expect(await run()).toEqual({ ok: false, error: "沒有權限" });
      signedIn = { email: "student@example.test", isAdmin: false, isMember: false };
      expect(await run()).toEqual({ ok: false, error: "沒有權限" });
      expect(calls()).toBe(0);
    });

    it(`${name} lets an administrator with no membership through`, async () => {
      signedIn = { email: "a@example.test", isAdmin: true, isMember: false };
      expect((await run()).ok).toBe(true);
    });
  }

  it("refuses an id that is not a uuid without calling the library", async () => {
    for (const bad of ["x", "", "1; drop table classes", `${id}0`]) {
      expect((await saveSettingsAction(bad, input)).ok, bad).toBe(false);
      expect((await resetClassCodeAction(bad)).ok, bad).toBe(false);
      expect((await archiveClassAction(bad, true)).ok, bad).toBe(false);
      expect((await addTeacherAction(bad, "b@example.test")).ok, bad).toBe(false);
      expect((await removeTeacherAction(bad, "b@example.test")).ok, bad).toBe(false);
    }
    expect(calls()).toBe(0);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hands the library the parsed settings, with the name trimmed and the input kinds in a fixed order", async () => {
    expect(await saveSettingsAction(id, input)).toEqual({ ok: true, data: { changed: ["name"] } });
    expect(updateClassSettings).toHaveBeenCalledWith(signedIn, id, { name: "Section A", redThreshold: 3, yellowThreshold: 6, statsFrom: null, statsTo: null, countedInputs: ["text", "timeout"] });
  });

  it("refuses settings the form would refuse, with the message alone, and calls nothing", async () => {
    expect(await saveSettingsAction(id, { ...input, redThreshold: 9, yellowThreshold: 4 })).toEqual({ ok: false, error: "黃燈門檻不能小於紅燈門檻" });
    expect(await saveSettingsAction(id, { ...input, countedInputs: [] })).toEqual({ ok: false, error: "至少要選一種輸入類型" });
    expect(await saveSettingsAction(id, { ...input, statsFrom: "2026-02-30" })).toEqual({ ok: false, error: "日期格式不正確" });
    expect((await saveSettingsAction(id, null)).ok).toBe(false);
    expect(updateClassSettings).not.toHaveBeenCalled();
  });

  it("treats anything but true as not archiving, so a stray value cannot archive", async () => {
    await archiveClassAction(id, "true" as never);
    await archiveClassAction(id, 1 as never);
    expect(setClassArchived.mock.calls.map((call) => call[2])).toEqual([false, false]);
  });

  it("refreshes the class page and the list after a change, and not after a refusal", async () => {
    await resetClassCodeAction(id);
    expect(revalidatePath).toHaveBeenCalledWith(`/classes/${id}`);
    expect(revalidatePath).toHaveBeenCalledWith("/classes");
    revalidatePath.mockClear();
    resetClassCode.mockRejectedValue(new Error("班級已封存，不能修改設定"));
    expect(await resetClassCodeAction(id)).toEqual({ ok: false, error: "班級已封存，不能修改設定" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hands the teacher actions the class and the email as typed, and the library does the checking", async () => {
    await addTeacherAction(id, " B@Example.test ");
    expect(addTeacher).toHaveBeenCalledWith(signedIn, id, " B@Example.test ");
    await removeTeacherAction(id, "b@example.test");
    expect(removeTeacher).toHaveBeenCalledWith(signedIn, id, "b@example.test");
  });

  it("turns a non-string email into text rather than passing it on, so a stray value cannot reach the library as an object", async () => {
    await addTeacherAction(id, { toString: () => "x" } as never);
    await removeTeacherAction(id, ["b@example.test"] as never);
    expect([addTeacher.mock.calls[0][2], removeTeacher.mock.calls[0][2]].map((v) => typeof v)).toEqual(["string", "string"]);
  });

  it("answers a refusal from the library with its message, and refreshes nothing", async () => {
    removeTeacher.mockRejectedValue(new Error("班級至少要有一位老師"));
    expect(await removeTeacherAction(id, "b@example.test")).toEqual({ ok: false, error: "班級至少要有一位老師" });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
