/**
 * The runtimes page, with its links to the website and the app downloads, is for administrators and for anyone who has
 * been added to an organization or a project. `isMember` is counted from the membership rows rather than from the
 * project roles, because a member of an organization that has no project yet has no project role.
 */
export const canOpenRuntimes = (user: { isAdmin: boolean; isMember: boolean }) => user.isAdmin || user.isMember;

/**
 * Classes may be created by anyone the runtimes page is open to: there is no teacher application. A student has a
 * Google account and nothing else, so the entry stays hidden from them.
 */
export const canOpenClasses = canOpenRuntimes;
