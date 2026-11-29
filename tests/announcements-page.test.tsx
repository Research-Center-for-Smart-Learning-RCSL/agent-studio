import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as unknown[], synced: null as Date | null, locale: "zh-Hant" }));

vi.mock("../src/db/client", () => ({ db: { select: () => ({ from: () => ({ orderBy: async () => state.rows }) }) } }));
vi.mock("../src/app/(app)/announcements/announcements-seen", () => ({ AnnouncementsSeen: ({ through }: { through: string }) => <i data-through={through} /> }));
vi.mock("../src/lib/authz", () => ({ requireUser: async () => ({ email: "a@example.test" }) }));
vi.mock("../src/lib/platform-sync", () => ({ lastPlatformSync: async () => state.synced }));
vi.mock("../src/lib/i18n-server", () => ({
  getLocale: async () => state.locale,
  getTranslator: async () => (key: string) => key,
}));

const { default: AnnouncementsPage } = await import("../src/app/(app)/announcements/page");

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  title: { "zh-Hant": "中文標題", en: "English title" },
  body: { "zh-Hant": "第一行\n第二行", en: "English body" },
  banner: false,
  publishedAt: new Date("2026-11-29T02:00:00Z"),
  updatedAt: new Date("2026-11-29T02:00:00Z"),
  ...over,
});

beforeEach(() => {
  state.rows = [];
  state.synced = null;
  state.locale = "zh-Hant";
});

describe("announcements page", () => {
  it("shows the last sync time in Taipei time, and says so when nothing was ever synced", async () => {
    state.synced = new Date("2026-11-29T14:03:00Z");
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain("2026/11/29 22:03");
    state.synced = null;
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain("尚未從 OpenAI 平台匯入");
  });

  it("shows each announcement in the viewer's language, falling back to Traditional Chinese", async () => {
    state.rows = [row(), row({ id: 2, title: { "zh-Hant": "只有中文" }, body: { "zh-Hant": "只有中文內文" } })];
    state.locale = "en";
    const html = renderToStaticMarkup(await AnnouncementsPage());
    expect(html).toContain("English title");
    expect(html).toContain("English body");
    expect(html).toContain("只有中文");
    expect(html).not.toContain("中文標題");
  });

  it("marks an announcement as updated only when it was edited well after publishing", async () => {
    state.rows = [row()];
    expect(renderToStaticMarkup(await AnnouncementsPage())).not.toContain("更新於");
    state.rows = [row({ updatedAt: new Date("2026-11-29T05:00:00Z") })];
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain("更新於");
  });

  it("renders text as text, never as markup", async () => {
    state.rows = [row({ title: { "zh-Hant": "<img src=x onerror=alert(1)>" }, body: { "zh-Hant": "<script>alert(1)</script>" } })];
    const html = renderToStaticMarkup(await AnnouncementsPage());
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("says there are no announcements when the list is empty", async () => {
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain("目前沒有公告。");
  });

  it("hands the newest shown change to the read marker, and omits it when there is nothing to see", async () => {
    state.rows = [row(), row({ id: 2, publishedAt: new Date("2026-11-29T05:00:00Z"), updatedAt: new Date("2026-11-29T05:00:00Z") })];
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain('data-through="2026-11-29T05:00:00.000Z"');
    // An edit past the one-minute grace is the newest change; a quick fix right after publishing is not.
    state.rows = [row({ publishedAt: new Date("2026-11-29T01:00:00Z"), updatedAt: new Date("2026-11-29T09:00:00Z") })];
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain('data-through="2026-11-29T09:00:00.000Z"');
    state.rows = [row({ publishedAt: new Date("2026-11-29T01:00:00Z"), updatedAt: new Date("2026-11-29T01:00:30Z") })];
    expect(renderToStaticMarkup(await AnnouncementsPage())).toContain('data-through="2026-11-29T01:00:00.000Z"');
    state.rows = [];
    expect(renderToStaticMarkup(await AnnouncementsPage())).not.toContain("data-through");
  });
});
