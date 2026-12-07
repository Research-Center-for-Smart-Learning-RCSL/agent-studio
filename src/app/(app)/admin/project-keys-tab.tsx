"use client";

import { useEffect, useState } from "react";
import { Alert, App, Collapse } from "antd";
import { useI18n } from "@/lib/i18n-client";
import type { ProjectKeyOverview } from "@/lib/project-key-rows";
import { keysView, type KeyFilter } from "@/lib/project-key-view";
import { PHONE_QUERY, useMediaQuery } from "@/lib/use-media-query";
import { revokeProjectKeyAction, verifyProjectKeyAction, type ActionResult } from "../../actions";
import { AddKeyModal } from "./add-key-modal";
import styles from "./admin-panel.module.css";
import { ProjectKeysTable } from "./project-keys-table";
import { ProjectKeysToolbar } from "./project-keys-toolbar";
import { RegistryDriftCard } from "./registry-drift-card";
import { RegistryMigration } from "./registry-migration";
import type { DriftState } from "./use-registry-drift";

export type Act = <T>(promise: Promise<ActionResult<T>>, ok?: string) => Promise<ActionResult<T>>;

type Props = {
  isAdmin: boolean;
  organizations: { id: string; name: string; active: boolean }[];
  projects: { id: string; name: string; organizationId: string; active: boolean }[];
  act: Act;
  /** Read by the admin page, which shows how many keys await attention on this tab's own label. */
  drift: DriftState;
};

export function ProjectKeysTab({ isAdmin, organizations, projects, act, drift }: Props) {
  const { t } = useI18n();
  const { message } = App.useApp();
  const phone = useMediaQuery(PHONE_QUERY);
  const [overview, setOverview] = useState<ProjectKeyOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [filter, setFilter] = useState<KeyFilter>("all");
  const [search, setSearch] = useState("");
  const [chosenOrganization, setChosenOrganization] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = useState<string[]>([]);
  // Set while the dialog for a new key is open; a project id when it was opened from that project's own row.
  const [adding, setAdding] = useState<{ projectId?: string } | null>(null);
  // A project added elsewhere on the page changes what can be chosen here.
  const signature = `${organizations.length}/${projects.length}`;

  useEffect(() => {
    let current = true;
    fetch("/api/admin/project-keys", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<ProjectKeyOverview>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        if (current) {
          setOverview(data);
          setFailed(false);
        }
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [reload, signature]);

  const verify = async (id: number) => {
    setBusy(`verify:${id}`);
    try {
      const r = await act(verifyProjectKeyAction(id));
      if (r.ok && r.data) {
        if (r.data.ok) message.success(t("金鑰仍然有效"));
        else message.warning(t("OpenAI 不接受這把金鑰，或它屬於其他專案"));
        setReload((n) => n + 1);
      }
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: number) => {
    setBusy(`revoke:${id}`);
    try {
      const r = await act(revokeProjectKeyAction(id), t("已撤銷金鑰"));
      if (r.ok) setReload((n) => n + 1);
    } finally {
      setBusy(null);
    }
  };

  const view = overview ? keysView(overview.projects, { filter, search, organizationId: chosenOrganization }, overview.registryAvailable) : null;

  return (
    <div className={styles.stack}>
      <ProjectKeysToolbar
        phone={phone}
        counts={view?.counts ?? null}
        registryAvailable={overview?.registryAvailable ?? false}
        filter={view?.filter ?? filter}
        onFilter={(value) => {
          setFilter(value);
          setPage(1);
        }}
        organizations={view?.choices ?? []}
        organizationId={view?.organizationId ?? null}
        onOrganization={(id) => {
          setChosenOrganization(id);
          setPage(1);
        }}
        search={search}
        onSearch={(value) => {
          setSearch(value);
          setPage(1);
        }}
        onAdd={() => setAdding({})}
      />
      {failed && <Alert type="error" showIcon title={t("無法載入金鑰清單")} />}
      {overview && !overview.registryAvailable && <Alert type="warning" showIcon title={t("無法讀取 RCSL 登錄表，暫時不顯示與登錄表的比對。")} />}
      {isAdmin && <RegistryDriftCard drift={drift.drift} act={act} onChanged={drift.reload} onOpenImport={() => setToolsOpen(["registry"])} />}
      {isAdmin && (
        <Collapse
          size="small"
          activeKey={toolsOpen}
          onChange={(keys) => setToolsOpen(keys as string[])}
          items={[
            {
              key: "registry",
              label: t("RCSL 登錄表工具"),
              children: (
                <RegistryMigration
                  act={act}
                  onChanged={() => {
                    setReload((n) => n + 1);
                    drift.reload();
                  }}
                />
              ),
            },
          ]}
        />
      )}
      <ProjectKeysTable
        rows={view?.rows ?? []}
        page={page}
        onPage={setPage}
        loading={overview === null && !failed}
        phone={phone}
        busy={busy}
        onAdd={(projectId) => setAdding({ projectId })}
        onVerify={verify}
        onRevoke={revoke}
      />
      {adding && (
        <AddKeyModal
          isAdmin={isAdmin}
          phone={phone}
          organizations={organizations}
          projects={projects}
          initialProjectId={adding.projectId}
          act={act}
          onClose={() => setAdding(null)}
          onAdded={() => {
            setAdding(null);
            setReload((n) => n + 1);
            drift.reload();
          }}
        />
      )}
    </div>
  );
}
