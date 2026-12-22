import type { Locale } from "@/lib/i18n";

export type DirectorySort = "newest" | "oldest" | "name-asc" | "name-desc";

export function parseDirectorySort(value: string | null): DirectorySort {
  return value === "oldest" || value === "name-asc" || value === "name-desc" ? value : "newest";
}

export function sortDirectoryRows<Row extends { pinned: boolean; name: string; updatedAt: string }>(
  rows: Row[],
  sort: DirectorySort,
  locale: Locale,
): Row[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  // Stable sorting preserves the directory query's order when the selected field ties.
  return [...rows].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    switch (sort) {
      case "newest": return 0; // The query already ranked these by updatedAt, newest first.
      case "oldest": return a.updatedAt.localeCompare(b.updatedAt);
      case "name-asc": return collator.compare(a.name, b.name);
      case "name-desc": return collator.compare(b.name, a.name);
    }
  });
}
