import { LanguageSelect } from "@/lib/i18n-client";
import { getLocale, getTranslator } from "@/lib/i18n-server";
import { signOut } from "@/auth";
import { canOpenClasses, canOpenRuntimes } from "@/lib/access";
import { canOpenAdmin, requireUser } from "@/lib/authz";
import { logsConfigured } from "@/lib/logs";
import { cookies } from "next/headers";
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { organizations, projects } from "@/db/schema";
import { announcementStatus } from "@/lib/announcement-status";
import { dismissedCookie } from "@/lib/announcement-shared";
import { AnnouncementBanner } from "./announcement-banner";
import { AnnouncementLink } from "./announcement-link";
import { AnnouncementStatusProvider } from "./announcement-status";
import { AppSidebar, type SidebarKey } from "./app-sidebar";
import { AppAccessMenu } from "./app-access-menu";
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
  const status = await announcementStatus(user.email, await getLocale(), (await cookies()).get(dismissedCookie)?.value);
  const items: { key: SidebarKey; label: string }[] = [
    { key: "agents", label: "Agents" },
    ...(canOpenRuntimes(user) ? [{ key: "runtimes" as const, label: t("執行環境") }] : []),
    ...(canOpenClasses(user) ? [{ key: "classes" as const, label: t("班級") }] : []),
    ...(logsConfigured() ? [{ key: "logs" as const, label: "Logs" }] : []),
    ...(canOpenAdmin(user) ? [{ key: "admin" as const, label: t("管理") }] : []),
  ];
  return (
    <AnnouncementStatusProvider initial={status} renderId={crypto.randomUUID()}>
      <div className="studio-shell">
        <AppSidebar items={items} />
        <div className="studio-body">
          <header className="studio-header">
            <div className="studio-header-inner">
              {scopeProjects.length > 0 && <ScopeFilter projects={scopeProjects} userEmail={user.email} />}
              <div className="studio-account">
                <AnnouncementLink />
                <AppAccessMenu email={user.email} />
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
          <AnnouncementBanner />
          <main className="studio-main">{children}</main>
          <AppSound />
        </div>
      </div>
    </AnnouncementStatusProvider>
  );
}
