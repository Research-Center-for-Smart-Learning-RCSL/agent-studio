import { z } from "zod";
import type { Locale } from "./i18n";

/** Text per interface language. Traditional Chinese is the source; the other languages are optional translations. */
export type LocalizedText = Partial<Record<Locale, string>>;

export const maxAnnouncementTitle = 120;
export const maxAnnouncementBody = 4000;
/** The largest value of the integer id column; anything above it can only fail inside the database. */
export const maxAnnouncementId = 2_147_483_647;

export const announcementLocales: readonly Locale[] = ["zh-Hant", "en", "pl"];

export type AnnouncementInput = { id?: number; title: LocalizedText; body: LocalizedText; banner: boolean };

function localized(label: "標題" | "內文", max: number) {
  const tooLong = `${label}過長`;
  const required = `${label}（繁體中文）不可空白`;
  const optional = z.string().trim().max(max, tooLong).optional();
  return z.object({
    "zh-Hant": z.string({ error: required }).trim().min(1, required).max(max, tooLong),
    en: optional,
    pl: optional,
  });
}

const announcementSchema = z.object({
  id: z.number().int().positive().max(maxAnnouncementId).optional(),
  title: localized("標題", maxAnnouncementTitle),
  body: localized("內文", maxAnnouncementBody),
  banner: z.boolean(),
});

/** Keeps only the languages that were filled in, so an empty translation never hides the fallback. */
function compact(text: Record<string, string | undefined>): LocalizedText {
  const result: LocalizedText = {};
  for (const locale of announcementLocales) {
    const value = text[locale]?.trim();
    if (value) result[locale] = value;
  }
  return result;
}

/** Validates what an administrator submits. Messages are plain source strings: the form shows them translated. */
export function parseAnnouncement(input: unknown): AnnouncementInput {
  const parsed = announcementSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  const { id, title, body, banner } = parsed.data;
  return { id, title: compact(title), body: compact(body), banner };
}

/** Whether two texts hold the same words in every language, whatever order their keys came back in. */
export function sameText(a: LocalizedText, b: LocalizedText): boolean {
  return announcementLocales.every((locale) => (a[locale] ?? "") === (b[locale] ?? ""));
}

/** The text in the viewer's language, or the Traditional Chinese source when that translation is missing. */
export function pickText(text: LocalizedText, locale: Locale): string {
  return text[locale]?.trim() || text["zh-Hant"]?.trim() || "";
}

/** An edit counts as an update only after this long, so fixing a typo right after publishing does not show one. */
const updateGraceMs = 60_000;

export function wasUpdated(publishedAt: Date, updatedAt: Date): boolean {
  return updatedAt.getTime() - publishedAt.getTime() > updateGraceMs;
}

type Timed = { publishedAt: Date; updatedAt: Date };

/** When the announcement last changed for a reader: its publication, or a later edit that counts as an update. */
export function changedAt(row: Timed): Date {
  return wasUpdated(row.publishedAt, row.updatedAt) ? row.updatedAt : row.publishedAt;
}

export function latestChange(rows: readonly Timed[]): Date | null {
  return rows.reduce<Date | null>((latest, row) => { const at = changedAt(row); return latest && latest >= at ? latest : at; }, null);
}

/** Whether anything was published or updated after the reader last opened the page; with no visit yet, anything at all is unread. */
export function hasUnread(rows: readonly Timed[], seenAt: Date | null): boolean {
  return rows.some((row) => seenAt === null || changedAt(row) > seenAt);
}
