"use client";

import { Button, Pagination, Popconfirm, Space, Table, Tag, Tooltip, Typography, type TableColumnsType } from "antd";
import { formatTaipei, formatTaipeiDate } from "@/lib/format-time";
import { useI18n } from "@/lib/i18n-client";
import type { KeyView, RegistryStatus } from "@/lib/project-key-rows";
import { PAGE_SIZE, clampPage, pageOf, startsOrganization, startsProject, type Row } from "@/lib/project-key-view";
import styles from "./admin-panel.module.css";

function RegistryTag({ status }: { status: RegistryStatus | null }) {
  const { t } = useI18n();
  // Null means the registry could not be read, so there is nothing to compare with.
  if (status === null) return <>-</>;
  if (status === "same") return <Tag color="green">{t("一致")}</Tag>;
  if (status === "different") {
    return (
      <Tooltip title={t("登錄表登記的是另一把金鑰。平板與機器人仍讀取登錄表，請在登錄表更新。")}>
        <Tag color="orange">{t("不同")}</Tag>
      </Tooltip>
    );
  }
  return (
    <Tooltip title={t("登錄表沒有這個專案，平板與機器人讀不到這把金鑰。")}>
      <Tag>{t("登錄表沒有")}</Tag>
    </Tooltip>
  );
}

// What the columns leave out: who added the key and when, the full verification time and the fingerprint, which an
// administrator compares with the backend's log; on a phone also the last four characters the columns have no room for.
function Details({ keyView, phone }: { keyView: KeyView; phone: boolean }) {
  const { t, locale } = useI18n();
  const time = (value: string | null) => (value ? formatTaipei(value, locale) : "-");
  return (
    <Space size={[20, 4]} wrap className={styles.keyDetails}>
      {phone && (
        <span>
          <Typography.Text type="secondary">{t("金鑰")} </Typography.Text>
          <Tag>{`…${keyView.lastFour}`}</Tag>
        </span>
      )}
      <span>
        <Typography.Text type="secondary">{t("新增者")} </Typography.Text>
        {`${keyView.createdBy} (${time(keyView.createdAt)})`}
      </span>
      <span>
        <Typography.Text type="secondary">{t("最近驗證")} </Typography.Text>
        {time(keyView.verifiedAt)}
      </span>
      <span>
        <Typography.Text type="secondary">{t("指紋")} </Typography.Text>
        <Typography.Text code>{keyView.fingerprint}</Typography.Text>
      </span>
    </Space>
  );
}

type Props = {
  rows: Row[];
  page: number;
  onPage: (page: number) => void;
  loading: boolean;
  phone: boolean;
  busy: string | null;
  onAdd: (projectId: string) => void;
  onVerify: (id: number) => void;
  onRevoke: (id: number) => void;
};

export function ProjectKeysTable({ rows, page, onPage, loading, phone, busy, onAdd, onVerify, onRevoke }: Props) {
  const { t, locale } = useI18n();
  // The table gets only the rows of this page, so the first row of a page always names its organization and project.
  const shown = pageOf(rows, page);

  const status = (row: Row) =>
    row.key ? (
      <RegistryTag status={row.key.registry} />
    ) : (
      <Space size={6} wrap>
        <Tag color="orange">{t("尚無金鑰")}</Tag>
        {!!row.project.registryKeys && <Typography.Text type="secondary">{t("登錄表有 {0} 把", [row.project.registryKeys])}</Typography.Text>}
      </Space>
    );

  const actions = (row: Row) => {
    const key = row.key;
    if (!key) {
      return (
        <Button size="small" type="primary" ghost onClick={() => onAdd(row.project.projectId)}>
          {t("新增金鑰")}
        </Button>
      );
    }
    return (
      <Space size={4}>
        <Button size="small" loading={busy === `verify:${key.id}`} onClick={() => onVerify(key.id)}>{t("驗證")}</Button>
        <Popconfirm
          title={t("撤銷這把金鑰？")}
          description={t("Studio 會刪除這把金鑰並不再提供它。它在 OpenAI 仍然有效，請另外到 OpenAI 刪除。")}
          okText={t("撤銷")}
          cancelText={t("取消")}
          placement="topRight"
          okButtonProps={{ danger: true }}
          onConfirm={() => onRevoke(key.id)}
        >
          <Button size="small" danger loading={busy === `revoke:${key.id}`}>{t("撤銷")}</Button>
        </Popconfirm>
      </Space>
    );
  };

  // A phone has no room for a column per fact, so what follows the name goes under it and the actions keep a column.
  const columns: TableColumnsType<Row> = phone
    ? [
        {
          title: t("專案"),
          render: (_, row, index) => (
            <>
              {startsProject(shown, index) && (
                <>
                  <Typography.Text type="secondary" className={styles.keyOrganization}>{row.project.organizationName}</Typography.Text>
                  <div>{row.project.name}</div>
                </>
              )}
              <Space size={4} wrap className={styles.keyBadges}>
                {row.key && <Tag>{`…${row.key.lastFour}`}</Tag>}
                {status(row)}
              </Space>
            </>
          ),
        },
        { title: t("操作"), render: (_, row) => actions(row) },
      ]
    : [
        { title: t("組織"), render: (_, row, index) => startsOrganization(shown, index) && row.project.organizationName },
        { title: t("專案"), render: (_, row, index) => startsProject(shown, index) && row.project.name },
        { title: t("金鑰"), render: (_, row) => (row.key ? <Tag>{`…${row.key.lastFour}`}</Tag> : "-") },
        { title: t("狀態"), render: (_, row) => status(row) },
        { title: t("最近驗證"), render: (_, row) => (row.key?.verifiedAt ? formatTaipeiDate(row.key.verifiedAt, locale) : "-") },
        { title: t("操作"), render: (_, row) => actions(row) },
      ];

  return (
    <>
      <Table<Row>
        size="small"
        rowKey="rowKey"
        loading={loading}
        dataSource={shown}
        pagination={false}
        locale={{ emptyText: t("沒有符合的專案") }}
        scroll={phone ? undefined : { x: 720 }}
        rowClassName={(_, index) => (startsOrganization(shown, index) ? styles.organizationStart : "")}
        expandable={{
          columnWidth: 36,
          rowExpandable: (row) => row.key !== null,
          expandedRowRender: (row) => row.key && <Details keyView={row.key} phone={phone} />,
        }}
        columns={columns}
      />
      {rows.length > PAGE_SIZE && (
        <Pagination className={styles.keyPages} size="small" align="end" showSizeChanger={false} current={clampPage(rows.length, page)} pageSize={PAGE_SIZE} total={rows.length} onChange={onPage} />
      )}
    </>
  );
}
