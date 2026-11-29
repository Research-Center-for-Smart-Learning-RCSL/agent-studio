export type ClickedLink = {
  href: string | null;
  target: string | null;
  download: boolean;
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

/**
 * Where a click on a link would take the page away from it, as a path with its query and hash, or null when the click
 * stays on the page: another tab or window, a download, a modified or non-primary click, another origin, or the same
 * path and query (a hash change). Used to ask before a draft is lost; the caller then navigates itself.
 */
export function leaveTarget(link: ClickedLink, here: { origin: string; href: string }): string | null {
  if (!link.href || link.button !== 0 || link.download) return null;
  if (link.ctrlKey || link.metaKey || link.shiftKey || link.altKey) return null;
  if (link.target && link.target !== "_self") return null;
  let to: URL;
  let current: URL;
  try {
    current = new URL(here.href);
    to = new URL(link.href, current);
  } catch {
    return null;
  }
  if (to.origin !== here.origin) return null;
  if (to.pathname === current.pathname && to.search === current.search) return null;
  return `${to.pathname}${to.search}${to.hash}`;
}
