import Link from "next/link";
import styles from "../classes.module.css";

export const CLASS_TABS = ["roster", "agents", "results", "settings"] as const;
export type ClassTab = (typeof CLASS_TABS)[number];

/** The id of the interaction statistics settings, which the statistics tab links to by hash. */
export const INTERACTION_SETTINGS_ANCHOR = "interaction-settings";

export const interactionSettingsHref = (classId: string) => `/classes/${classId}?tab=settings#${INTERACTION_SETTINGS_ANCHOR}`;

/** The id of the per-agent thresholds within those settings, which a view of one agent links to. */
export const AGENT_THRESHOLDS_ANCHOR = "agent-thresholds";

export const agentThresholdsHref = (classId: string) => `/classes/${classId}?tab=settings#${AGENT_THRESHOLDS_ANCHOR}`;

/** The tab named in the address, or the first one when it is missing or not one of ours. */
export function tabFrom(value: string | string[] | undefined): ClassTab {
  return CLASS_TABS.find((tab) => tab === value) ?? CLASS_TABS[0];
}

/** Links, not client state: a tab has its own address, so it survives a refresh and can be shared. The page translates the labels. */
export function ClassTabs({ classId, active, labels, label }: { classId: string; active: ClassTab; labels: Record<ClassTab, string>; label: string }) {
  return (
    <nav className={styles.tabs} aria-label={label}>
      {CLASS_TABS.map((tab) => (
        <Link key={tab} className={styles.tab} href={tab === CLASS_TABS[0] ? `/classes/${classId}` : `/classes/${classId}?tab=${tab}`} aria-current={tab === active ? "page" : undefined}>
          {labels[tab]}
        </Link>
      ))}
    </nav>
  );
}
