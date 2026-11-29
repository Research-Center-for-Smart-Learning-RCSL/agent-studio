/** What the layout shows about announcements. Kept free of server and validation imports, since the browser reads it too. */
export type AnnouncementStatus = {
  unread: boolean;
  /** The newest header announcement the person has not closed. `version` changes when the announcement is edited. */
  banner: { version: string; text: string } | null;
};

export const noAnnouncementStatus: AnnouncementStatus = { unread: false, banner: null };

/** Holds the version of the last header announcement the person closed; the server leaves that one out. */
export const dismissedCookie = "studio-announcement-dismissed";

/** Only characters that are safe in a cookie value, so it needs no encoding on either side. */
export function bannerVersion(id: number, updatedAt: Date): string {
  return `${id}-${updatedAt.getTime()}`;
}

/** The status from the server's answer, or null when the answer is not shaped like one. */
export function parseAnnouncementStatus(value: unknown): AnnouncementStatus | null {
  if (!value || typeof value !== "object") return null;
  const { unread, banner } = value as { unread?: unknown; banner?: unknown };
  if (typeof unread !== "boolean") return null;
  if (banner === null) return { unread, banner: null };
  if (!banner || typeof banner !== "object") return null;
  const { version, text } = banner as { version?: unknown; text?: unknown };
  return typeof version === "string" && typeof text === "string" ? { unread, banner: { version, text } } : null;
}

/**
 * What to show: an answer from a poll counts only while the server render it was asked during is still the latest one,
 * since a newer render (after a save, or after the page marked announcements read) knows more. A banner the person has
 * closed in this session stays closed until it is edited.
 */
export function currentStatus(state: {
  initial: AnnouncementStatus;
  renderId: string;
  polled: { renderId: string; status: AnnouncementStatus } | null;
  dismissed: string | null;
}): AnnouncementStatus {
  const base = state.polled && state.polled.renderId === state.renderId ? state.polled.status : state.initial;
  return base.banner && base.banner.version === state.dismissed ? { ...base, banner: null } : base;
}
