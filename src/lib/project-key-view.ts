// How the project keys tab lists what the server sent: which projects a filter keeps, in what order, and where a run of
// rows of one organization or project begins. Pure and free of node imports so the browser can use it; the runtime
// exports of project-key-rows.ts pull in node:crypto.
import type { KeyView, ProjectKeysView } from "./project-key-rows";

export type KeyFilter = "all" | "no_key" | "registry";

export type Row = { rowKey: string; project: ProjectKeysView; key: KeyView | null };

// Not the interface language's collation: the order must not change when the language does, and "Group 2" comes before "Group 10".
const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** Compares two names the way the table orders them, for lists that should agree with it. */
export const compareNames = (a: string, b: string) => names.compare(a, b);
const ids = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Organizations are ordered by name and then id, so two organizations with one name still form separate runs.
const byOrganizationThenProject = (a: ProjectKeysView, b: ProjectKeysView) =>
  names.compare(a.organizationName, b.organizationName) || ids(a.organizationId, b.organizationId) || names.compare(a.name, b.name) || ids(a.projectId, b.projectId);

/** The organizations the projects belong to, in the table's order, each with how many projects it has. */
export function organizationsOf(projects: ProjectKeysView[]): { id: string; name: string; projects: number }[] {
  const found = new Map<string, { id: string; name: string; projects: number }>();
  for (const project of projects) {
    const organization = found.get(project.organizationId) ?? { id: project.organizationId, name: project.organizationName, projects: 0 };
    organization.projects++;
    found.set(project.organizationId, organization);
  }
  return [...found.values()].sort((a, b) => names.compare(a.name, b.name) || ids(a.id, b.id));
}

/** The projects of one organization, or all of them when none is chosen. */
export const inOrganization = (projects: ProjectKeysView[], organizationId: string | null) => (organizationId ? projects.filter((p) => p.organizationId === organizationId) : projects);

/** The registry lists this project with another key, or does not list it at all, so the devices do not read Studio's key yet. */
export const registryDiffers = (project: ProjectKeysView) => project.keys.some((key) => key.registry === "different" || key.registry === "missing");

export function tally(projects: ProjectKeysView[]) {
  return { all: projects.length, noKey: projects.filter((p) => p.keys.length === 0).length, registry: projects.filter(registryDiffers).length };
}

/** The filter in force: the registry one lapses once the registry is out of reach or differs on nothing. */
export const effectiveFilter = (filter: KeyFilter, registry: number, registryAvailable: boolean): KeyFilter => (filter === "registry" && !(registryAvailable && registry > 0) ? "all" : filter);

const keeps = (project: ProjectKeysView, filter: KeyFilter) => (filter === "no_key" ? project.keys.length === 0 : filter === "registry" ? registryDiffers(project) : true);

/** One row per key, or one row for a project that has none, for the projects the filter and the search keep. */
export function visibleRows(projects: ProjectKeysView[], filter: KeyFilter, search: string): Row[] {
  const needle = search.trim().toLowerCase();
  return projects
    .filter((p) => keeps(p, filter) && (!needle || `${p.organizationName} ${p.name}`.toLowerCase().includes(needle)))
    .sort(byOrganizationThenProject)
    .flatMap((project): Row[] => (project.keys.length ? project.keys.map((key) => ({ rowKey: `k${key.id}`, project, key })) : [{ rowKey: `p${project.projectId}`, project, key: null }]));
}

/** What the tab shows for the projects read and what has been chosen: the organization, the filter and the search. */
export function keysView(projects: ProjectKeysView[], chosen: { filter: KeyFilter; search: string; organizationId: string | null }, registryAvailable: boolean) {
  const choices = organizationsOf(projects);
  // A chosen organization that has since gone from the list no longer narrows anything.
  const organizationId = choices.some((organization) => organization.id === chosen.organizationId) ? chosen.organizationId : null;
  // The counts follow the organization, so they add up to what the table shows.
  const scoped = inOrganization(projects, organizationId);
  const counts = tally(scoped);
  const filter = effectiveFilter(chosen.filter, counts.registry, registryAvailable);
  return { choices, organizationId, counts, filter, rows: visibleRows(scoped, filter, chosen.search) };
}

/** Whether the row at `index` of the rows on show opens a run of its organization, whose name is then written once. */
export const startsOrganization = (rows: Row[], index: number) => index === 0 || rows[index - 1].project.organizationId !== rows[index].project.organizationId;

/** Whether the row at `index` opens a run of its project, which has several rows when it holds several keys. */
export const startsProject = (rows: Row[], index: number) => index === 0 || rows[index - 1].project.projectId !== rows[index].project.projectId;

export const PAGE_SIZE = 20;

/** A page number kept within the pages there are, so a narrower filter never leaves the table on an empty page. */
export const clampPage = (total: number, page: number) => Math.min(Math.max(1, page), Math.max(1, Math.ceil(total / PAGE_SIZE)));

/** The rows of a page, counted from 1. */
export const pageOf = (rows: Row[], page: number): Row[] => {
  const current = clampPage(rows.length, page);
  return rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
};
