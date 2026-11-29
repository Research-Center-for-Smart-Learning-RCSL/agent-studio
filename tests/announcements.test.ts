import { describe, expect, it } from "vitest";
import { bannerVersion, currentStatus, parseAnnouncementStatus } from "../src/lib/announcement-shared";
import { changedAt, hasUnread, latestChange, maxAnnouncementBody, maxAnnouncementId, maxAnnouncementTitle, parseAnnouncement, pickText, sameText, wasUpdated } from "../src/lib/announcements";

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
    expect(() => parseAnnouncement({ ...valid, id: maxAnnouncementId + 1 })).toThrow();
    expect(parseAnnouncement({ ...valid, id: maxAnnouncementId }).id).toBe(maxAnnouncementId);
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
    // Exactly a minute is still a quick fix: the boundary decides whether a fix made at the last second lights the dot.
    expect(wasUpdated(published, new Date("2026-11-29T10:01:00Z"))).toBe(false);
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

  it("is read when the visit is exactly the newest change, which is what the page records", () => {
    expect(hasUnread([row("10:00:00")], at("10:00:00"))).toBe(false);
    expect(hasUnread([row("10:00:00", "10:30:00")], at("10:30:00"))).toBe(false);
    expect(hasUnread([row("10:00:00")], at("09:59:59"))).toBe(true);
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

describe("sameText", () => {
  it("compares every language and ignores the order the keys came back in", () => {
    expect(sameText({ "zh-Hant": "甲", en: "A" }, { en: "A", "zh-Hant": "甲" })).toBe(true);
    expect(sameText({ "zh-Hant": "甲" }, { "zh-Hant": "甲", pl: "A" })).toBe(false);
    expect(sameText({ "zh-Hant": "甲" }, { "zh-Hant": "乙" })).toBe(false);
  });
});

describe("announcement status shared with the browser", () => {
  it("accepts only an answer shaped like a status", () => {
    expect(parseAnnouncementStatus({ unread: true, banner: null })).toEqual({ unread: true, banner: null });
    expect(parseAnnouncementStatus({ unread: false, banner: { version: "1-2", text: "x" } })).toEqual({ unread: false, banner: { version: "1-2", text: "x" } });
    for (const bad of [null, "x", {}, { unread: "yes", banner: null }, { unread: true }, { unread: true, banner: { version: 1, text: "x" } }, { unread: true, banner: "x" }]) {
      expect(parseAnnouncementStatus(bad)).toBeNull();
    }
  });

  it("builds a cookie-safe version that changes with every edit", () => {
    const a = bannerVersion(3, new Date("2026-11-29T10:00:00Z"));
    expect(a).toMatch(/^[0-9-]+$/);
    expect(bannerVersion(3, new Date("2026-11-29T10:05:00Z"))).not.toBe(a);
    expect(bannerVersion(4, new Date("2026-11-29T10:00:00Z"))).not.toBe(a);
  });
});

describe("currentStatus", () => {
  const quiet = { unread: false, banner: null };
  const lit = { unread: true, banner: { version: "1-1", text: "x" } };

  it("uses the server render until a poll has answered", () => {
    expect(currentStatus({ initial: quiet, renderId: "r1", polled: null, dismissed: null })).toEqual(quiet);
  });

  it("lets a poll made during the current render win", () => {
    expect(currentStatus({ initial: quiet, renderId: "r1", polled: { renderId: "r1", status: lit }, dismissed: null })).toEqual(lit);
  });

  it("lets a newer render win over an older poll even when the render says the same thing as the one before", () => {
    // The dot was lit by a poll, the person opened the page, and the layout rendered again with an identical "nothing" status.
    expect(currentStatus({ initial: quiet, renderId: "r2", polled: { renderId: "r1", status: lit }, dismissed: null })).toEqual(quiet);
  });

  it("hides a closed banner but not the dot, and shows an edited one again", () => {
    expect(currentStatus({ initial: lit, renderId: "r1", polled: null, dismissed: "1-1" })).toEqual({ unread: true, banner: null });
    expect(currentStatus({ initial: { unread: false, banner: { version: "1-2", text: "x" } }, renderId: "r1", polled: null, dismissed: "1-1" }).banner).not.toBeNull();
  });
});

