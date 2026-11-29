"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AppstoreOutlined, CloseOutlined, NotificationOutlined, FileSearchOutlined, MenuFoldOutlined, MenuOutlined, MenuUnfoldOutlined, PlayCircleOutlined, SettingOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { useAnnouncementStatus } from "./announcement-status";
import { SidebarRobots } from "./sidebar-robots";

export type SidebarKey = "agents" | "announcements" | "runtimes" | "logs" | "admin";

const icons: Record<SidebarKey, ReactNode> = {
  agents: <AppstoreOutlined />,
  announcements: <NotificationOutlined />,
  runtimes: <PlayCircleOutlined />,
  logs: <FileSearchOutlined />,
  admin: <SettingOutlined />,
};

const hrefs: Record<SidebarKey, string> = { agents: "/", announcements: "/announcements", runtimes: "/runtimes", logs: "/logs", admin: "/admin" };

function activeKey(pathname: string): SidebarKey | undefined {
  if (pathname === "/" || pathname.startsWith("/agents")) return "agents";
  if (pathname.startsWith("/announcements")) return "announcements";
  if (pathname.startsWith("/runtimes")) return "runtimes";
  if (pathname.startsWith("/logs")) return "logs";
  if (pathname.startsWith("/admin")) return "admin";
}

const storageKey = "agent-studio:sidebar-collapsed";
/** Below this width the sidebar is a drawer over the page (the same breakpoint as the CSS). */
const PHONE_QUERY = "(max-width: 860px)";

function usePhone() {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia(PHONE_QUERY);
      query.addEventListener("change", notify);
      return () => query.removeEventListener("change", notify);
    },
    () => window.matchMedia(PHONE_QUERY).matches,
    () => false,
  );
}

const focusable = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])";

export function AppSidebar({ items }: { items: { key: SidebarKey; label: string }[] }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const drawer = phone && open;
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const current = activeKey(pathname);
  const { status } = useAnnouncementStatus();
  const hasDot = (key: SidebarKey) => key === "announcements" && status.unread;
  const anyDot = items.some((item) => hasDot(item.key));

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey) === "1";
      queueMicrotask(() => setCollapsed(saved));
    } catch { /* Storage can be unavailable. */ }
  }, []);

  // Following a link on a phone should reveal the page, not leave the menu over it.
  useEffect(() => {
    queueMicrotask(() => setOpen(false));
  }, [pathname]);

  // While the drawer is open the page behind it cannot be reached by keyboard or screen reader; it also leaves the tab order
  // while closed, so Tab does not walk into links that are off screen.
  useEffect(() => {
    const body = document.querySelector(".studio-body");
    if (!drawer) return;
    body?.setAttribute("inert", "");
    panel.current?.querySelector<HTMLElement>(".studio-drawer-close")?.focus();
    return () => body?.removeAttribute("inert");
  }, [drawer]);

  const wasDrawer = useRef(false);
  useEffect(() => {
    // Focus goes back to the button that opened the menu, whichever way it was dismissed.
    if (wasDrawer.current && !drawer) trigger.current?.focus();
    wasDrawer.current = drawer;
  }, [drawer]);

  function onDrawerKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!drawer) return;
    if (event.key === "Escape") {
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key !== "Tab") return;
    const items = [...(panel.current?.querySelectorAll<HTMLElement>(focusable) ?? [])].filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  function toggleCollapsed() {
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem(storageKey, next ? "1" : "0"); } catch { /* Storage is optional. */ }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={`studio-menu-button${anyDot ? " has-dot" : ""}`}
        aria-label={anyDot ? `${t("開啟選單")} (${t("有新公告")})` : t("開啟選單")}
        aria-expanded={drawer}
        aria-controls="studio-sidebar"
        onClick={() => setOpen(true)}
      >
        <MenuOutlined />
      </button>
      {open && <div className="studio-sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />}
      <aside
        ref={panel}
        id="studio-sidebar"
        className={`studio-sidebar${collapsed ? " is-collapsed" : ""}${open ? " is-open" : ""}`}
        // A closed drawer holds nothing the keyboard or a screen reader should reach; the desktop rail is always available.
        inert={phone && !open}
        role={drawer ? "dialog" : undefined}
        aria-modal={drawer ? true : undefined}
        aria-label={drawer ? t("主導覽") : undefined}
        onKeyDown={onDrawerKeyDown}
      >
        <div className="studio-sidebar-top">
          <Link href="/" className="studio-brand" title="RCSL Agent Studio">
            <span className="studio-mark" aria-hidden="true" />
            <span className="studio-brand-name">RCSL Agent Studio</span>
          </Link>
          <button
            type="button"
            className="studio-drawer-close"
            aria-label={t("關閉選單")}
            onClick={() => setOpen(false)}
          >
            <CloseOutlined aria-hidden="true" />
          </button>
          <button
            type="button"
            className="studio-collapse studio-collapse-top"
            aria-label={collapsed ? t("展開側欄") : t("收合側欄")}
            aria-pressed={collapsed}
            title={collapsed ? t("展開側欄") : t("收合側欄")}
            onClick={toggleCollapsed}
          >
            <span className="studio-nav-icon" aria-hidden="true">{collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}</span>
          </button>
        </div>
        <nav className="studio-nav" aria-label={t("主導覽")}>
          {items.map((item) => (
            <Link
              key={item.key}
              href={hrefs[item.key]}
              className={current === item.key ? "is-active" : undefined}
              aria-current={current === item.key ? "page" : undefined}
              aria-label={hasDot(item.key) ? `${item.label} (${t("有新公告")})` : undefined}
              title={item.label}
            >
              <span className="studio-nav-icon" aria-hidden="true">{icons[item.key]}</span>
              <span className="studio-nav-label">{item.label}</span>
              {hasDot(item.key) && <span className="studio-nav-dot" aria-hidden="true" />}
            </Link>
          ))}
        </nav>
        <SidebarRobots drawerOpen={open} />
        <button
          type="button"
          className="studio-collapse"
          aria-label={collapsed ? t("展開側欄") : t("收合側欄")}
          aria-pressed={collapsed}
          title={collapsed ? t("展開側欄") : t("收合側欄")}
          onClick={toggleCollapsed}
        >
          <span className="studio-nav-icon" aria-hidden="true">{collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}</span>
          <span className="studio-nav-label">{t("收合側欄")}</span>
        </button>
      </aside>
    </>
  );
}
