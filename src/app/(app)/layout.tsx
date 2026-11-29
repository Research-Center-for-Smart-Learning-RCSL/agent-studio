import { LanguageSelect } from "@/lib/i18n-client";
import { getLocale, getTranslator } from "@/lib/i18n-server";
import { signOut } from "@/auth";
import { canOpenAdmin, requireUser } from "@/lib/authz";
import { logsConfigured } from "@/lib/logs";
import { asc, desc, eq, gt, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { announcements, organizations, projects, users } from "@/db/schema";
import { hasUnread, pickText } from "@/lib/announcements";
import { AnnouncementBanner } from "./announcement-banner";
import { AppSidebar, type SidebarKey } from "./app-sidebar";
import { AppSound } from "./app-sound";
import { ScopeFilter } from "./scope-filter";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const t = await getTranslator();
  const user = await requireUser();
  const visibleProjectIds = user.isAdmin ? undefined : [...user.projectRoles.keys()];
  const scopeProjects = visibleProjectIds && visibleProjectIds.length === 0 ? [] : await db
    .select({ id: projects.id, name: projects.name, organizationId: organizations.id, organizationName: organizations.name })
    .from(projects)
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .where(visibleProjectIds ? inArray(projects.id, visibleProjectIds) : undefined)
    .orderBy(asc(organizations.name), asc(organizations.id), asc(projects.name), asc(projects.id));
  const [[banner], [me]] = await Promise.all([
    db
      .select({ id: announcements.id, title: announcements.title, updatedAt: announcements.updatedAt })
      .from(announcements)
      .where(eq(announcements.banner, true))
      .orderBy(desc(announcements.publishedAt), desc(announcements.id))
      .limit(1),
    db.select({ seenAt: users.announcementsSeenAt }).from(users).where(eq(users.email, user.email)),
  ]);
  const seenAt = me?.seenAt ?? null;
  // Only announcements touched since the last visit can be unread, so the list read stays short.
  const recent = await db
    .select({ publishedAt: announcements.publishedAt, updatedAt: announcements.updatedAt })
    .from(announcements)
    .where(seenAt ? gt(announcements.updatedAt, seenAt) : undefined)
    .limit(50);
  const unreadAnnouncements = hasUnread(recent, seenAt);
  const bannerText = banner ? pickText(banner.title, await getLocale()) : "";
  const items: { key: SidebarKey; label: string; dot?: boolean }[] = [
    { key: "agents", label: "Agents" },
    { key: "announcements", label: t("公告"), dot: unreadAnnouncements },
    { key: "runtimes", label: t("執行環境") },
    ...(logsConfigured() ? [{ key: "logs" as const, label: "Logs" }] : []),
    ...(canOpenAdmin(user) ? [{ key: "admin" as const, label: t("管理") }] : []),
  ];
  return (
    <div className="studio-shell">
      <AppSidebar items={items} />
      <div className="studio-body">
        <header className="studio-header">
          <div className="studio-header-inner">
            {scopeProjects.length > 0 && <ScopeFilter projects={scopeProjects} userEmail={user.email} />}
            <div className="studio-account">
              <LanguageSelect />
              <span className="studio-email" title={user.email}>{user.email}</span>
              <form
                action={async () => {
                  "use server";
                  await signOut({ redirectTo: "/login" });
                }}
              >
                <button className="studio-button" type="submit">{t("登出")}</button>
              </form>
            </div>
          </div>
        </header>
        {banner && bannerText && <AnnouncementBanner version={`${banner.id}:${banner.updatedAt.toISOString()}`} text={bannerText} />}
        <main className="studio-main">{children}</main>
        <AppSound />
      </div>
    </div>
  );
}
