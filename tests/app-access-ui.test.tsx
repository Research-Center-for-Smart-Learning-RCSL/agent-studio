import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const translate = (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i: string) => String(values[Number(i)]));
vi.mock("../src/lib/i18n-client", () => ({
  useI18n: () => ({ t: translate, error: (m: string) => m }),
  LanguageSelect: () => <span data-language />,
}));
vi.mock("../src/lib/i18n-server", () => ({ getTranslator: async () => translate }));
vi.mock("../src/app/app-access-actions", () => ({ setAppAccessAction: vi.fn() }));
vi.mock("../src/app/join/[code]/actions", () => ({ bindAccount: vi.fn(), signInToJoin: vi.fn(), switchAccount: vi.fn() }));
const auth = vi.fn();
vi.mock("../src/auth", () => ({ auth: () => auth(), devLoginEnabled: false }));
const lookupInvite = vi.fn();
vi.mock("../src/lib/class-join", () => ({ lookupInvite: (...args: unknown[]) => lookupInvite(...args) }));
vi.mock("../src/lib/env", () => ({ env: { chatAppUrl: "https://chat.example.test" } }));
const appAccessChoice = vi.fn();
vi.mock("../src/lib/app-access", () => ({ appAccessChoice: (...args: unknown[]) => appAccessChoice(...args) }));

const { AppAccessControl } = await import("../src/app/app-access-control");
const { AppAccessMenu } = await import("../src/app/(app)/app-access-menu");
const JoinPage = (await import("../src/app/join/[code]/page")).default;

beforeEach(() => {
  auth.mockReset();
  lookupInvite.mockReset();
  appAccessChoice.mockReset();
});

describe("the control", () => {
  it("offers the two ways, marks the one in force, and says what it does and does not change", () => {
    const html = renderToStaticMarkup(<AppAccessControl mode="class" />);
    expect(html).toContain("完整原權限");
    expect(html).toContain("班級內權限");
    expect(html).toMatch(/value="class"[^>]*checked|checked[^>]*value="class"/);
    expect(html).not.toMatch(/value="full"[^>]*checked|checked[^>]*value="full"/);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain("你在 Studio 的權限不變");
    expect(renderToStaticMarkup(<AppAccessControl mode="full" />)).toMatch(/value="full"[^>]*checked|checked[^>]*value="full"/);
  });
});

describe("the header menu", () => {
  it("shows for someone who has a choice, on the mode they have", async () => {
    appAccessChoice.mockResolvedValue({ mode: "class" });
    const html = renderToStaticMarkup(await AppAccessMenu({ email: "t1@example.com" }));
    expect(appAccessChoice).toHaveBeenCalledWith("t1@example.com");
    expect(html).toContain("聊天網站身分");
    expect(html).toMatch(/value="class"[^>]*checked|checked[^>]*value="class"/);
  });

  it("shows nothing for someone who has none", async () => {
    appAccessChoice.mockResolvedValue(null);
    expect(await AppAccessMenu({ email: "s1@example.com" })).toBeNull();
  });
});

describe("the join page", () => {
  const open = async () => renderToStaticMarkup(await JoinPage({ params: Promise.resolve({ code: "ABCDEFGHJK" }) } as never));
  const bound = { state: "bound", className: "Section A", studentName: "Student 1" };

  it("offers the choice to a bound person who has one, above the way on to the chat site", async () => {
    auth.mockResolvedValue({ user: { email: "T1@Example.com" } });
    lookupInvite.mockResolvedValue(bound);
    appAccessChoice.mockResolvedValue({ mode: "full" });
    const html = await open();
    expect(appAccessChoice).toHaveBeenCalledWith("t1@example.com");
    expect(html).toContain("你在聊天網站上的身分");
    expect(html.indexOf("你在聊天網站上的身分")).toBeLessThan(html.indexOf("前往聊天網站"));
  });

  it("offers nothing to a student with no Studio access", async () => {
    auth.mockResolvedValue({ user: { email: "s1@example.com" } });
    lookupInvite.mockResolvedValue(bound);
    appAccessChoice.mockResolvedValue(null);
    const html = await open();
    expect(html).not.toContain("你在聊天網站上的身分");
    expect(html).toContain("前往聊天網站");
  });

  it("does not look for a choice before the binding is done, or when signed out", async () => {
    auth.mockResolvedValue({ user: { email: "t1@example.com" } });
    for (const state of [{ state: "ready", className: "A", studentName: "B" }, { state: "taken" }, { state: "duplicate" }, { state: "invalid" }]) {
      lookupInvite.mockResolvedValue(state);
      appAccessChoice.mockResolvedValue({ mode: "full" });
      expect(await open()).not.toContain("你在聊天網站上的身分");
    }
    auth.mockResolvedValue(null);
    expect(await open()).not.toContain("你在聊天網站上的身分");
    expect(appAccessChoice).not.toHaveBeenCalled();
  });
});
