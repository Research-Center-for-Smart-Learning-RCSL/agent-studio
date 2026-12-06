import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/app/(app)/directory-robot", () => ({ DirectoryRobot: ({ variant }: { variant: string }) => <i data-robot={variant} /> }));
// The page decides from the user it is given, so each test sets who is signed in.
let signedIn = { email: "a@example.test", isAdmin: false, isMember: true };
vi.mock("../src/lib/authz", () => ({ requireUser: async () => signedIn }));
vi.mock("../src/lib/i18n-server", () => ({ getTranslator: async () => (key: string) => key }));

const { default: RuntimesPage } = await import("../src/app/(app)/runtimes/page");

beforeEach(() => {
  signedIn = { email: "a@example.test", isAdmin: false, isMember: true };
});

describe("runtimes page", () => {
  it("lists the website and both app download folders as links that open in a new tab", async () => {
    const html = renderToStaticMarkup(await RuntimesPage());
    expect(html).toContain('href="https://agent.rcsl.online"');
    expect(html).toContain('href="https://drive.google.com/drive/folders/1e_Z1lfUA1RbBJIp3W76rLKRnIzrgPgFj?usp=sharing"');
    expect(html).toContain('href="https://drive.google.com/drive/folders/1kN_NsrdOsK422Fc94Mub6qCW6QZG_4xm?usp=sharing"');
    expect(html.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(3);
  });

  it("puts the robot and the tablet together under one App heading, apart from the website", async () => {
    const html = renderToStaticMarkup(await RuntimesPage());
    const apps = /<section[^>]*aria-labelledby="runtime-apps"[^>]*>([\s\S]*?)<\/section>/.exec(html)?.[1] ?? "";
    expect(apps).toContain("App 下載");
    expect(apps).toContain("1e_Z1lfUA1RbBJIp3W76rLKRnIzrgPgFj");
    expect(apps).toContain("1kN_NsrdOsK422Fc94Mub6qCW6QZG_4xm");
    expect(apps).not.toContain("agent.rcsl.online");
    expect(html).toContain("agent.rcsl.online");
  });

  it("has a mascot beside the page title", async () => {
    const html = renderToStaticMarkup(await RuntimesPage());
    expect(html).toMatch(/<h1[^>]*>執行環境<\/h1><i data-robot="runtimes"/);
  });

  it("tells the robot and the tablet apart", async () => {
    const html = renderToStaticMarkup(await RuntimesPage());
    expect(html).toContain("實體機器人");
    expect(html).toContain("平板");
    expect(html).not.toContain("最近更新");
  });

  it("is shown to someone added to an organization or a project, and to an administrator who was added to none", async () => {
    for (const user of [{ isAdmin: false, isMember: true }, { isAdmin: true, isMember: false }]) {
      signedIn = { email: "a@example.test", ...user };
      expect(renderToStaticMarkup(await RuntimesPage())).toContain("agent.rcsl.online");
    }
  });

  it("is not found for an account nobody has added anywhere, and shows none of its links", async () => {
    signedIn = { email: "nobody@example.test", isAdmin: false, isMember: false };
    await expect(RuntimesPage()).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });
});
