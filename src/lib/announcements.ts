import { z } from "zod";
import type { Locale } from "./i18n";

/** Text per interface language. Traditional Chinese is the source; the other languages are optional translations. */
export type LocalizedText = Partial<Record<Locale, string>>;

export const maxAnnouncementTitle = 120;
export const maxAnnouncementBody = 4000;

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
  id: z.number().int().positive().optional(),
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

/** The text in the viewer's language, or the Traditional Chinese source when that translation is missing. */
export function pickText(text: LocalizedText, locale: Locale): string {
  return text[locale]?.trim() || text["zh-Hant"]?.trim() || "";
}

/** An edit counts as an update only after this long, so fixing a typo right after publishing does not show one. */
const updateGraceMs = 60_000;

export function wasUpdated(publishedAt: Date, updatedAt: Date): boolean {
  return updatedAt.getTime() - publishedAt.getTime() > updateGraceMs;
}
