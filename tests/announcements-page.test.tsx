import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as unknown[], locale: "zh-Hant" }));

vi.mock("../src/db/client", () => ({ db: { select: () => ({ from: () => ({ orderBy: async () => state.rows }) }) } }));
vi.mock("../src/app/(app)/announcements/announcements-seen", () => ({ AnnouncementsSeen: ({ through }: { through: string }) => <i data-through={through} /> }));
vi.mock("../src/app/(app)/directory-robot", () => ({ DirectoryRobot: ({ variant }: { variant: string }) => <i data-robot={variant} /> }));
vi.mock("../src/lib/authz", () => ({ requireUser: async () => ({ email: "a@example.test" }) }));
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
  state.locale = "zh-Hant";
});

describe("announcements page", () => {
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

  it("renders the text as Markdown, with headings below the card title and links opening in a new tab", async () => {
    state.rows = [row({ body: { "zh-Hant": "# 大標\n\n**粗體** 與 [連結](https://example.test/a)\n\n- 一\n- 二\n\n| a | b |\n|---|---|\n| 1 | 2 |" } })];
    const html = renderToStaticMarkup(await AnnouncementsPage());
    expect(html).toContain("<h3>大標</h3>");
    expect(html).toContain("<strong>粗體</strong>");
    expect(html).toContain('<a href="https://example.test/a" target="_blank" rel="noopener noreferrer">連結</a>');
    expect(html).toContain("<li>一</li>");
    expect(html).toContain("<table>");
  });

  it("does not turn script links, raw HTML or images in the text into live markup", async () => {
    state.rows = [row({ body: { "zh-Hant": "[點我](javascript:alert(1)) <b onclick=x>粗</b> ![圖](https://example.test/i.png)" } })];
    const html = renderToStaticMarkup(await AnnouncementsPage());
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<b ");
    expect(html).not.toContain("<img");
    // Escaped, so a reader sees the characters instead of a working element or handler.
    expect(html).toContain("&lt;b onclick=x&gt;");
    expect(html).toMatch(/<a href="" target="_blank"[^>]*>點我<\/a>/);
  });

  it("opens only the newest announcement, folding the older ones", async () => {
    state.rows = [
      row({ id: 3, title: { "zh-Hant": "最新" } }),
      row({ id: 2, title: { "zh-Hant": "較舊" } }),
      row({ id: 1, title: { "zh-Hant": "最舊" } }),
    ];
    const html = renderToStaticMarkup(await AnnouncementsPage());
    const cards = html.match(/<details[^>]*>/g) ?? [];
    expect(cards).toHaveLength(3);
    expect(cards.map((tag) => / open=""/.test(tag))).toEqual([true, false, false]);
    expect(html.indexOf("最新")).toBeLessThan(html.indexOf("較舊"));
  });

  it("shows who to contact as a mail link, and the mascot, even with no announcements", async () => {
    const html = renderToStaticMarkup(await AnnouncementsPage());
    expect(html).toContain('href="mailto:cw.huang.work@gmail.com"');
    expect(html).toContain("有問題嗎？請聯絡管理員");
    expect(html).toContain('data-robot="announcements"');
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
