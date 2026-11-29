import { describe, expect, it } from "vitest";
import { changedAt, hasUnread, latestChange, maxAnnouncementBody, maxAnnouncementTitle, parseAnnouncement, pickText, wasUpdated } from "../src/lib/announcements";

const valid = { title: { "zh-Hant": "標題" }, body: { "zh-Hant": "內文" }, banner: false };

describe("parseAnnouncement", () => {
  it("requires Traditional Chinese in both fields and makes the translations optional", () => {
    expect(parseAnnouncement(valid)).toEqual({ id: undefined, title: { "zh-Hant": "標題" }, body: { "zh-Hant": "內文" }, banner: false });
    expect(() => parseAnnouncement({ ...valid, title: { "zh-Hant": "  " } })).toThrow("標題（繁體中文）不可空白");
    expect(() => parseAnnouncement({ ...valid, body: { en: "only English" } })).toThrow("內文（繁體中文）不可空白");
  });

  it("keeps only the languages that were filled in, trimmed", () => {
    const parsed = parseAnnouncement({ ...valid, title: { "zh-Hant": " 標題 ", en: " Title ", pl: "   " }, banner: true });
    expect(parsed.title).toEqual({ "zh-Hant": "標題", en: "Title" });
    expect(parsed.banner).toBe(true);
  });

  it("rejects text over the limits in any language, and a missing banner flag", () => {
    expect(() => parseAnnouncement({ ...valid, title: { "zh-Hant": "x", pl: "x".repeat(maxAnnouncementTitle + 1) } })).toThrow("標題過長");
    expect(() => parseAnnouncement({ ...valid, body: { "zh-Hant": "x".repeat(maxAnnouncementBody + 1) } })).toThrow("內文過長");
    expect(() => parseAnnouncement({ title: valid.title, body: valid.body })).toThrow();
    expect(() => parseAnnouncement({ ...valid, id: 0 })).toThrow();
  });
});

describe("pickText", () => {
  const text = { "zh-Hant": "中文", en: "English" };
  it("uses the viewer's language and falls back to Traditional Chinese", () => {
    expect(pickText(text, "en")).toBe("English");
    expect(pickText(text, "pl")).toBe("中文");
    expect(pickText(text, "zh-Hant")).toBe("中文");
    expect(pickText({}, "en")).toBe("");
  });
});

describe("wasUpdated", () => {
  it("ignores an edit made within a minute of publishing", () => {
    const published = new Date("2026-11-29T10:00:00Z");
    expect(wasUpdated(published, new Date("2026-11-29T10:00:59Z"))).toBe(false);
    expect(wasUpdated(published, new Date("2026-11-29T10:01:30Z"))).toBe(true);
  });
});

describe("unread announcements", () => {
  const at = (time: string) => new Date(`2026-11-29T${time}Z`);
  const row = (published: string, updated = published) => ({ publishedAt: at(published), updatedAt: at(updated) });

  it("counts everything as unread until the first visit, and nothing when there are no announcements", () => {
    expect(hasUnread([row("10:00:00")], null)).toBe(true);
    expect(hasUnread([], null)).toBe(false);
  });

  it("is read once the visit came after the newest change, and unread for anything published after it", () => {
    expect(hasUnread([row("10:00:00")], at("10:05:00"))).toBe(false);
    expect(hasUnread([row("10:00:00"), row("10:10:00")], at("10:05:00"))).toBe(true);
  });

  it("treats a real edit after the visit as unread, but not a quick fix right after publishing", () => {
    expect(hasUnread([row("10:00:00", "10:30:00")], at("10:05:00"))).toBe(true);
    expect(hasUnread([row("10:00:00", "10:00:30")], at("10:00:10"))).toBe(false);
  });

  it("reports the newest change that readers can see", () => {
    expect(changedAt(row("10:00:00", "10:00:30"))).toEqual(at("10:00:00"));
    expect(changedAt(row("10:00:00", "10:30:00"))).toEqual(at("10:30:00"));
    expect(latestChange([row("10:00:00"), row("09:00:00", "11:00:00")])).toEqual(at("11:00:00"));
    expect(latestChange([])).toBeNull();
  });
});
