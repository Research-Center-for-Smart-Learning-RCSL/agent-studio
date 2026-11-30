import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const state = vi.hoisted(() => ({ results: [] as unknown[], fail: false, logged: [] as string[] }));

vi.mock("server-only", () => ({}));
// Every query in the module is a chain that ends in an await; each await takes the next prepared result, in call order.
vi.mock("../src/db/client", () => {
  const chain: unknown = new Proxy({}, {
    get: (_target, property) =>
      property === "then"
        ? (resolve: (value: unknown) => void, reject: (error: unknown) => void) => (state.fail ? reject(new Error("database is down")) : resolve(state.results.shift()))
        : () => chain,
  });
  return { db: { select: () => chain } };
});
vi.mock("../src/lib/request-log", () => ({ logEvent: (event: string) => state.logged.push(event), shortMessage: (error: unknown) => String(error) }));
vi.mock("next/link", () => ({ default: ({ children, href, ...rest }: { children: ReactNode; href: string }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const { announcementStatus, readAnnouncementStatus } = await import("../src/lib/announcement-status");
const { bannerVersion } = await import("../src/lib/announcement-shared");
const { AnnouncementStatusProvider } = await import("../src/app/(app)/announcement-status");
const { AnnouncementBanner } = await import("../src/app/(app)/announcement-banner");
const { AnnouncementLink } = await import("../src/app/(app)/announcement-link");

const at = (time: string) => new Date(`2026-11-29T${time}Z`);
const banner = { id: 7, title: { "zh-Hant": "中文標題", en: "English title" }, updatedAt: at("10:00:00") };
const row = { publishedAt: at("10:00:00"), updatedAt: at("10:00:00") };

beforeEach(() => {
  state.results = [];
  state.fail = false;
  state.logged = [];
});

describe("announcementStatus", () => {
  it("is unread before the first visit, with the banner in the viewer's language", async () => {
    state.results = [[banner], [{ seenAt: null }], [row]];
    expect(await announcementStatus("a@example.test", "en", undefined)).toEqual({
      unread: true,
      banner: { version: bannerVersion(7, banner.updatedAt), text: "English title" },
    });
  });

  it("is read when the last visit came after the newest change", async () => {
    state.results = [[banner], [{ seenAt: at("10:05:00") }], []];
    expect((await announcementStatus("a@example.test", "zh-Hant", undefined)).unread).toBe(false);
  });

  it("leaves out the banner the viewer closed, but not an edited one", async () => {
    state.results = [[banner], [{ seenAt: null }], [row]];
    expect((await announcementStatus("a@example.test", "en", bannerVersion(7, banner.updatedAt))).banner).toBeNull();
    state.results = [[banner], [{ seenAt: null }], [row]];
    expect((await announcementStatus("a@example.test", "en", bannerVersion(7, at("09:00:00")))).banner).not.toBeNull();
  });

  it("lets the endpoint see the failure instead of an empty answer", async () => {
    state.fail = true;
    await expect(readAnnouncementStatus("a@example.test", "en", undefined)).rejects.toThrow("database is down");
  });

  it("shows neither, and logs, when the database fails, so every page still opens", async () => {
    state.fail = true;
    expect(await announcementStatus("a@example.test", "en", undefined)).toEqual({ unread: false, banner: null });
    expect(state.logged).toEqual(["announcement_status_failed"]);
  });
});

describe("header banner", () => {
  const render = (initial: { unread: boolean; banner: { version: string; text: string } | null }) =>
    renderToStaticMarkup(<AnnouncementStatusProvider initial={initial} renderId="r1"><AnnouncementBanner /></AnnouncementStatusProvider>);

  it("links to the announcements page with the text and a named close button", () => {
    const html = render({ unread: false, banner: { version: "7-1", text: "11/30 起 Agent 一律在 Studio 編輯" } });
    expect(html).toContain('href="/announcements"');
    expect(html).toContain("11/30 起 Agent 一律在 Studio 編輯");
    expect(html).toContain('aria-label="關閉公告"');
  });

  it("puts the close button before the title, at the left", () => {
    const html = render({ unread: false, banner: { version: "7-1", text: "標題文字" } });
    expect(html.indexOf("關閉公告")).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="關閉公告"')).toBeLessThan(html.indexOf("標題文字"));
  });

  it("renders nothing without an announcement to show", () => {
    expect(render({ unread: true, banner: null })).toBe("");
  });
});

describe("header entry", () => {
  const render = (unread: boolean) =>
    renderToStaticMarkup(<AnnouncementStatusProvider initial={{ unread, banner: null }} renderId="r1"><AnnouncementLink /></AnnouncementStatusProvider>);

  it("always links to the announcements page, named for assistive technology", () => {
    const html = render(false);
    expect(html).toContain('href="/announcements"');
    expect(html).toContain("系統公告");
    expect(html).not.toContain("studio-announcement-link-dot");
    // The visible text already names the link; the icon inside is hidden from assistive technology.
    expect(/<a[^>]*aria-label/.test(html)).toBe(false);
  });

  it("shows one dot, and says so in its name, when something is unread", () => {
    const html = render(true);
    expect(html.match(/studio-announcement-link-dot/g)).toHaveLength(1);
    expect(html).toContain('aria-label="系統公告 (有新公告)"');
  });
});

