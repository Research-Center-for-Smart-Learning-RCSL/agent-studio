"use client";

import { useState } from "react";
import { Button, Input, Segmented, Select, Typography } from "antd";
import { useI18n } from "@/lib/i18n-client";
import type { KeyFilter } from "@/lib/project-key-view";
import styles from "./admin-panel.module.css";

type Props = {
  phone: boolean;
  /** Null until the projects have been read. */
  counts: { all: number; noKey: number; registry: number } | null;
  registryAvailable: boolean;
  /** The filter in force, which is not the one chosen when that one has lapsed. */
  filter: KeyFilter;
  onFilter: (filter: KeyFilter) => void;
  organizations: { id: string; name: string; projects: number }[];
  organizationId: string | null;
  onOrganization: (id: string | null) => void;
  search: string;
  onSearch: (value: string) => void;
  onAdd: () => void;
};

export function ProjectKeysToolbar({ phone, counts, registryAvailable, filter, onFilter, organizations, organizationId, onOrganization, search, onSearch, onAdd }: Props) {
  const { t } = useI18n();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const activeFilters = Number(filter !== "all") + Number(organizationId !== null);
  // The registry filter exists only while the registry can be compared with and there is something it differs on.
  const options: { value: KeyFilter; label: string }[] = counts
    ? [
        { value: "all", label: `${t("全部")} ${counts.all}` },
        { value: "no_key", label: `${t("尚無金鑰")} ${counts.noKey}` },
        ...(registryAvailable && counts.registry > 0 ? [{ value: "registry" as const, label: `${t("與登錄表不一致")} ${counts.registry}` }] : []),
      ]
    : [];

  return (
    <div className={styles.keysToolbar}>
      <Button type="primary" className={styles.keysAdd} onClick={onAdd}>
        + {t("新增金鑰")}
      </Button>
      {phone && <Button aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
        {activeFilters ? t("篩選（{0}）", [activeFilters]) : t("篩選")}
      </Button>}
      {counts && (!phone ? <Segmented<KeyFilter> value={filter} onChange={onFilter} options={options} /> : filtersOpen && (
        <Select<KeyFilter> aria-label={t("專案篩選")} value={filter} onChange={onFilter} options={options} className={styles.keysOrganizationSelect} />
      ))}
      {/* One organization has nothing to choose between, which is what a manager of a single organization sees. */}
      {organizations.length > 1 && (!phone || filtersOpen) && (
        <Select
          allowClear
          showSearch={{ optionFilterProp: "label" }}
          className={styles.keysOrganizationSelect}
          placeholder={t("全部組織")}
          aria-label={t("組織")}
          value={organizationId ?? undefined}
          onChange={(value) => onOrganization(value ?? null)}
          options={organizations.map((organization) => ({ value: organization.id, label: organization.name, projects: organization.projects }))}
          optionRender={(option) => (
            <>
              <span>{option.label}</span> <Typography.Text type="secondary">{option.data.projects}</Typography.Text>
            </>
          )}
          popupMatchSelectWidth={phone ? true : 380}
          classNames={{ popup: { root: "admin-scope-dropdown" } }}
        />
      )}
      <Input allowClear className={styles.keysSearch} value={search} onChange={(event) => onSearch(event.target.value)} placeholder={t("搜尋組織或專案")} aria-label={t("搜尋組織或專案")} />
    </div>
  );
}
