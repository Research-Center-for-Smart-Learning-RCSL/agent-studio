import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/link", () => ({ default: ({ children, href, ...rest }: { children: ReactNode; href: string }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("../src/lib/i18n-client", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("../src/app/(app)/sidebar-robots", () => ({ SidebarRobots: () => null }));

const { AppSidebar } = await import("../src/app/(app)/app-sidebar");
const { AnnouncementStatusProvider } = await import("../src/app/(app)/announcement-status");

const render = (dot: boolean) =>
  renderToStaticMarkup(
    <AnnouncementStatusProvider initial={{ unread: dot, banner: null }} renderId="r1">
      <AppSidebar items={[{ key: "agents", label: "Agents" }, { key: "announcements", label: "公告" }, { key: "runtimes", label: "執行環境" }]} />
    </AnnouncementStatusProvider>,
  );

describe("sidebar unread dot", () => {
  it("shows one dot on the announcements entry and on the phone menu button, and names it for screen readers", () => {
    const html = render(true);
    expect(html.match(/studio-nav-dot/g)).toHaveLength(1);
    const link = /<a[^>]*href="\/announcements"[^>]*>[\s\S]*?<\/a>/.exec(html)?.[0] ?? "";
    expect(link).toContain("studio-nav-dot");
    expect(link).toContain('aria-label="公告 (有新公告)"');
    expect(html).toMatch(/class="studio-menu-button has-dot"/);
    expect(html).toContain('aria-label="開啟選單 (有新公告)"');
  });

  it("shows nothing when there is nothing new", () => {
    const html = render(false);
    expect(html).not.toContain("studio-nav-dot");
    expect(html).not.toContain("has-dot");
    expect(html).not.toContain("有新公告");
  });
});
