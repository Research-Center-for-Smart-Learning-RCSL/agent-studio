"use client";
import { useCallback, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Alert, Button, Checkbox, Input, Segmented, Select } from "antd";
import { ArrowRightOutlined, CalendarOutlined, FilterOutlined, GlobalOutlined, RobotOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { badRange, emptyFilters, filterParams, hiddenFilterCount, runtimeChoice, runtimePatch, type ListFilters } from "@/lib/logs-format";
import { useLogsResource } from "./logs-client";
import type { AgentPlatform } from "@/lib/logs-types";
import { PlatformTag, SearchSyntaxHelp } from "./logs-ui";
import styles from "./logs.module.css";

const keys = Object.keys(emptyFilters) as (keyof ListFilters)[];

/** The list's filters live in the address, so Back from a conversation returns to the same search. */
export function useUrlFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const filters = useMemo(() => {
    const next = { ...emptyFilters };
    for (const key of keys) next[key] = search.get(key) ?? "";
    return next;
  }, [search]);
  const set = useCallback((patch: Partial<ListFilters>) => {
    const params = new URLSearchParams(search.toString());
    for (const [key, value] of Object.entries(patch)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [pathname, router, search]);
  const params = useMemo(() => filterParams(filters), [filters]);
  // Clearing the filters keeps the record open beside the list (the turn it was opened on).
  const reset = () => {
    const turn = search.get("turn");
    router.replace(turn ? `${pathname}?turn=${encodeURIComponent(turn)}` : pathname, { scroll: false });
  };
  return { filters, params, set, reset, bad: badRange(filters) };
}

/** Text that is applied on Enter or when it loses focus, not on every keystroke. */
type RobotOption = { serial: string; name: string | null };

/** Robots are picked by name; a serial that has no name, or is not among the recent ones, is still matched by its serial. */
function RobotSelect({ value, onChange }: { value: string; onChange: (robot: string) => void }) {
  const { t } = useI18n();
  const robots = useLogsResource<{ items: RobotOption[] }>("/v1/robots");
  const options = (robots.data?.items ?? [])
    .filter((robot) => !robot.serial.startsWith("temp-"))
    .map((robot) => ({ value: robot.serial, label: robot.name ?? robot.serial, serial: robot.serial }));
  const known = options.find((option) => option.value === value);
  return (
    <Select
      showSearch
      allowClear
      style={{ width: 190 }}
      placeholder={t("機器人名稱")}
      aria-label={t("機器人名稱")}
      loading={robots.loading}
      value={value || undefined}
      onChange={(robot) => onChange(robot ?? "")}
      options={value && !known ? [{ value, label: value, serial: value }, ...options] : options}
      optionRender={(option) => (
        <span>{option.label}{option.data.serial !== option.label && <span className={styles.sub}>{option.data.serial}</span>}</span>
      )}
      filterOption={(input, option) => `${option?.label ?? ""} ${option?.serial ?? ""}`.toLowerCase().includes(input.trim().toLowerCase())}
    />
  );
}

type AgentOption = { prompt_id: string; org: string; project: string; name: string; version: string | null; agent_platform?: AgentPlatform | null };

/** Agents are picked by name; an id that is not among the listed agents is still matched by the id. */
function AgentSelect({ value, onChange }: { value: string; onChange: (prompt: string) => void }) {
  const { t } = useI18n();
  const phone = useMediaQuery(PHONE_QUERY);
  const agents = useLogsResource<AgentOption[]>("/v1/agents");
  const options = (agents.data ?? []).map((agent) => ({
    value: agent.prompt_id,
    label: agent.name,
    where: [agent.org, agent.project].filter(Boolean).join(" / "),
    platform: agent.agent_platform ?? null,
  }));
  const known = options.find((option) => option.value === value);
  return (
    <Select
      showSearch
      allowClear
      style={{ width: 220 }}
      placeholder="Agent"
      aria-label={t("依 Agent 篩選")}
      loading={agents.loading}
      value={value || undefined}
      onChange={(prompt) => onChange(prompt ?? "")}
      options={value && !known ? [{ value, label: value, where: "", platform: null }, ...options] : options}
      // The menu is as wide as its field on a phone, so it cannot reach past the screen.
      popupMatchSelectWidth={phone ? true : 440}
      optionRender={(option) => (
        <span>{option.label}<PlatformTag platform={option.data.platform} />{option.data.where && <span className={styles.sub}>{option.data.where}</span>}</span>
      )}
      filterOption={(input, option) => `${option?.label ?? ""} ${option?.where ?? ""} ${option?.value ?? ""}`.toLowerCase().includes(input.trim().toLowerCase())}
    />
  );
}

function CommitInput({ value, onCommit, ...props }: { value: string; onCommit: (value: string) => void } & Omit<React.ComponentProps<typeof Input>, "value" | "onChange">) {
  const [draft, setDraft] = useState<{ from: string; text: string }>({ from: value, text: value });
  // A change from outside (Clear, Back) replaces what was being typed.
  const text = draft.from === value ? draft.text : value;
  const commit = () => { if (text.trim() !== value) onCommit(text.trim()); };
  return <Input {...props} value={text} onChange={(e) => setDraft({ from: value, text: e.target.value })} onPressEnter={commit} onBlur={commit} />;
}

export function FilterBar({ filters, set, reset, bad, showStatus = false, showKind = false, searchPlaceholder }: {
  filters: ListFilters; set: (patch: Partial<ListFilters>) => void; reset: () => void; bad: boolean; showStatus?: boolean; showKind?: boolean; searchPlaceholder: string;
}) {
  const { t } = useI18n();
  const active = keys.some((key) => filters[key] !== "");
  const phone = useMediaQuery(PHONE_QUERY);
  const [moreOpen, setMoreOpen] = useState(false);
  const hidden = hiddenFilterCount(filters);
  // On a phone the secondary filters wait behind one button; they open by themselves when one is set, so it is never a hidden condition.
  const showMore = !phone || moreOpen;
  const more = (
    <>
      {showKind && (
        <Select
          style={{ width: 150 }}
          allowClear
          placeholder={t("語音種類")}
          aria-label={t("語音種類")}
          value={filters.kind || undefined}
          onChange={(kind) => set({ kind: kind ?? "" })}
          options={[{ value: "stt", label: t("語音轉文字") }, { value: "tts", label: t("文字轉語音") }]}
        />
      )}
      {showStatus && (
        <Select
          style={{ width: 130 }}
          allowClear
          placeholder={t("狀態")}
          aria-label={t("狀態")}
          value={filters.status || undefined}
          onChange={(status) => set({ status: status ?? "" })}
          options={[{ value: "ok", label: t("成功") }, { value: "failed", label: t("失敗") }, { value: "no_response", label: t("無回應") }]}
        />
      )}
      <AgentSelect value={filters.prompt} onChange={(prompt) => set({ prompt })} />
      <RobotSelect value={filters.robot} onChange={(robot) => set({ robot })} />
      <Checkbox checked={filters.bookmarked === "1"} onChange={(e) => set({ bookmarked: e.target.checked ? "1" : "" })}>{t("只看書籤")}</Checkbox>
      {/* The date range starts a row of its own, so the two ends sit side by side and read as one condition. */}
      <span className={styles.rowBreak} aria-hidden="true" />
      <div className={styles.dateRange} role="group" aria-label={t("日期範圍")}>
        <span className={styles.dateLabel}><CalendarOutlined aria-hidden="true" /> {t("日期範圍")}</span>
        <Input className={styles.dateInput} type="date" prefix={<span className={styles.dateEnd}>{t("從")}</span>} value={filters.since} aria-label={t("起日")} onChange={(e) => set({ since: e.target.value })} />
        <ArrowRightOutlined className={styles.dateArrow} aria-hidden="true" />
        <Input className={styles.dateInput} type="date" prefix={<span className={styles.dateEnd}>{t("到")}</span>} value={filters.until} aria-label={t("迄日")} onChange={(e) => set({ until: e.target.value })} />
        <span className={styles.dateHint}>{t("台北時間（UTC+8），含起訖當日；留空代表不限")}</span>
      </div>
    </>
  );
  return (
    <div>
      <div className={styles.filters} role="search">
        <CommitInput className={styles.search} allowClear value={filters.q} placeholder={searchPlaceholder} aria-label={t("搜尋")} suffix={<SearchSyntaxHelp />} onCommit={(q) => set({ q })} />
        <Segmented
          className={styles.runtimeSwitch}
          aria-label={t("執行環境")}
          value={runtimeChoice(filters.runtime)}
          onChange={(choice) => set(runtimePatch(String(choice)))}
          options={[
            { value: "all", label: t("全部") },
            { value: "robot", label: <span><RobotOutlined /> {t("實體機器人")}</span> },
            { value: "web", label: <span><GlobalOutlined /> {t("網頁")}</span> },
          ]}
        />
        {phone && (
          <Button
            className={styles.filtersToggle}
            icon={<FilterOutlined />}
            aria-expanded={showMore}
            onClick={() => setMoreOpen((open) => !open)}
          >
            {t("篩選")}{hidden > 0 ? ` (${hidden})` : ""}
          </Button>
        )}
        {phone ? (showMore || hidden > 0) && <div className={styles.filtersMore}>{more}</div> : more}
        {active && <Button type="link" onClick={reset}>{t("清除條件")}</Button>}
      </div>
      {bad && <Alert style={{ marginBlockStart: 8 }} type="warning" showIcon title={t("起日晚於迄日，不會有任何結果")} />}
    </div>
  );
}
