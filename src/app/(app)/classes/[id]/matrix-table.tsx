"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Table, Tag } from "antd";
import { MinusCircleOutlined } from "@ant-design/icons";
import { useI18n } from "@/lib/i18n-client";
import type { MatrixCell, MatrixRow } from "@/lib/class-report";
import { statusLabels } from "@/lib/class-status-text";
import { StatusTag } from "./status-tag";
import styles from "../classes.module.css";

type Props = {
  /** The agents compared, in column order, each with the text the column is headed by. */
  agents: { id: string; label: string }[];
  /** The rows to show, already narrowed by the search. */
  rows: MatrixRow[];
  /** Every student, for the empty text. */
  total: number;
  attainment: Record<string, { met: number; of: number }>;
  /** Where the heading and the rate row stay while the students scroll: below the page's own header, or inside a box of their own. */
  sticky: { offsetHeader: number; getContainer?: () => HTMLElement | Window };
  /** The order chosen, kept by the page so the full-screen view opens in it. */
  sort: MatrixSort;
  onSortChange: (sort: MatrixSort) => void;
};

/** The column the comparison is ordered by: an agent's id or "targets". */
export type MatrixSort = { key: string; order: "ascend" | "descend" } | null;

const SHORT_SCREEN = "(max-height: 560px)";
const subscribeShort = (onChange: () => void) => {
  const query = window.matchMedia(SHORT_SCREEN);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

/** A phone on its side: a fixed heading and rate row would leave almost no room for the students. */
export const useShortScreen = () => useSyncExternalStore(subscribeShort, () => window.matchMedia(SHORT_SCREEN).matches, () => false);

/**
 * How tall the page's header is, for a table heading to stay just below it. The header wraps onto more lines on a narrow
 * screen, so it is measured rather than assumed; 0 where it does not stay at the top.
 */
export function useStudioHeaderHeight() {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const header = document.querySelector(".studio-header");
    if (!header) return;
    const measure = () => setHeight(getComputedStyle(header).position === "sticky" ? header.getBoundingClientRect().height : 0);
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  return height;
}

const cellOf = (row: MatrixRow, agentId: string): MatrixCell | undefined => (Object.hasOwn(row.cells, agentId) ? row.cells[agentId] : undefined);

/**
 * Every agent side by side, one student per row (issue #97). The student's number and name stay in view while the agents
 * scroll sideways. A cell is the count and status for that agent, "not given" when the student does not have it, and a
 * dash when the student cannot be looked up at all; the last two never enter the attainment row.
 */
export function MatrixTable({ agents, rows, total, attainment, sticky, sort, onSortChange }: Props) {
  const { t } = useI18n();
  const lightLabel = statusLabels(t);
  const wrapper = useRef<HTMLDivElement>(null);
  const short = useShortScreen();
  // With no rows antd sizes the separate rate-row table on its own, and the rates drift from their agents.
  const fixed = rows.length > 0 && !short;
  /** What the cell says to a screen reader: the fixed heading is a table of its own, so a cell must name its agent. */
  const said = (label: string, text: string) => <span className={styles.srOnly}>{t("{0}：{1}", [label, text])}</span>;
  const orderOf = (key: string) => (sort?.key === key ? sort.order : null);

  // Tabbing to a heading off to the side scrolls only the heading's own table; the students and rates must follow it.
  useEffect(() => {
    const box = wrapper.current;
    if (!box) return;
    const follow = (event: Event) => {
      const moved = event.target;
      if (!(moved instanceof HTMLElement) || !moved.classList.contains("ant-table-sticky-holder")) return;
      const body = box.querySelector<HTMLElement>(".ant-table-body");
      if (body && body.scrollLeft !== moved.scrollLeft) body.scrollLeft = moved.scrollLeft;
    };
    box.addEventListener("scroll", follow, true);
    return () => box.removeEventListener("scroll", follow, true);
  }, []);

  /** After turning a page, back to its first student if the table's top has scrolled out of sight. */
  const toTop = () => {
    const box = wrapper.current;
    if (!box) return;
    const container = sticky.getContainer?.() ?? window;
    const top = container instanceof Window ? 0 : container.getBoundingClientRect().top;
    const by = box.getBoundingClientRect().top - top - sticky.offsetHeader;
    if (by < 0) container.scrollBy({ top: by });
  };

  return (
    <div ref={wrapper}>
      <Table<MatrixRow>
        size="middle"
        rowKey="rosterId"
        pagination={rows.length > 50 ? { pageSize: 50, hideOnSinglePage: true } : false}
        dataSource={rows}
        locale={{ emptyText: total === 0 ? t("名單還是空的。") : t("沒有符合的學生。") }}
        scroll={{ x: "max-content" }}
        sticky={fixed ? sticky : false}
        onChange={(_pagination, _filters, sorter, extra) => {
          if (extra.action === "paginate") toTop();
          if (extra.action !== "sort" || Array.isArray(sorter)) return;
          onSortChange(sorter.order && sorter.columnKey !== undefined ? { key: String(sorter.columnKey), order: sorter.order } : null);
        }}
        columns={[
          { title: <span className={styles.matrixNo}>{t("學號")}</span>, dataIndex: "studentNo", fixed: "left" },
          // The row's header, so a screen reader moving down an agent's column says whose count it is.
          { title: t("姓名"), dataIndex: "name", fixed: "left", rowScope: "row", render: (name: string) => <span className={styles.matrixName}>{name}</span> },
          ...agents.map((agent) => ({
            title: <span className={styles.matrixHead}>{agent.label}</span>,
            key: agent.id,
            align: "right" as const,
            sortOrder: orderOf(agent.id),
            sorter: (a: MatrixRow, b: MatrixRow) => (cellOf(a, agent.id)?.effective ?? -1) - (cellOf(b, agent.id)?.effective ?? -1),
            render: (_: unknown, row: MatrixRow) => {
              const cell = cellOf(row, agent.id);
              if (cell === undefined)
                return (
                  <>
                    <span aria-hidden>–</span>
                    {said(agent.label, t("無資料"))}
                  </>
                );
              if (cell === null)
                return (
                  <>
                    <span className={styles.notCounted} aria-hidden>{t("未指派")}</span>
                    {said(agent.label, t("未指派"))}
                  </>
                );
              return (
                <StatusTag light={cell.light}>
                  <span aria-hidden>{cell.effective}</span>
                  {said(agent.label, t("{0} 次，{1}", [cell.effective, lightLabel[cell.light]]))}
                </StatusTag>
              );
            },
          })),
          {
            title: t("達標 Agent"),
            key: "targets",
            align: "right" as const,
            sortOrder: orderOf("targets"),
            sorter: (a: MatrixRow, b: MatrixRow) => (a.targets ? a.targets.met / a.targets.of : -1) - (b.targets ? b.targets.met / b.targets.of : -1),
            render: (_: unknown, row: MatrixRow) =>
              row.targets ? (
                <>
                  <span aria-hidden>{t("{0}/{1}", [row.targets.met, row.targets.of])}</span>
                  <span className={styles.srOnly}>{t("{0} 個 Agent 達標，共 {1} 個", [row.targets.met, row.targets.of])}</span>
                </>
              ) : row.state === "unbound" ? (
                <Tag icon={<MinusCircleOutlined aria-hidden />}>{t("未綁定")}</Tag>
              ) : row.state === "noAccount" ? (
                <Tag icon={<MinusCircleOutlined aria-hidden />} title={t("這位學生的綁定沒有保存 Google 帳號 ID，請重置綁定後重新綁定。")}>{t("帳號未知")}</Tag>
              ) : (
                <Tag icon={<MinusCircleOutlined aria-hidden />}>{t("未指派 agent")}</Tag>
              ),
          },
        ]}
        summary={() => (
          <Table.Summary fixed="bottom">
            <Table.Summary.Row>
              <Table.Summary.Cell index={0} colSpan={2}>{t("全班達標率")}</Table.Summary.Cell>
              {agents.map((agent, i) => {
                const rate = attainment[agent.id] ?? { met: 0, of: 0 };
                return (
                  <Table.Summary.Cell key={agent.id} index={i + 2} align="right">
                    {rate.of === 0 ? (
                      <>
                        <span className={styles.notCounted} aria-hidden>{t("無法計算")}</span>
                        {said(agent.label, t("無法計算"))}
                      </>
                    ) : (
                      <>
                        <span aria-hidden>{t("{0}/{1}", [rate.met, rate.of])}</span>
                        {said(agent.label, t("{0} 位達標，共 {1} 位", [rate.met, rate.of]))}
                      </>
                    )}
                  </Table.Summary.Cell>
                );
              })}
              <Table.Summary.Cell index={agents.length + 2} />
            </Table.Summary.Row>
          </Table.Summary>
        )}
      />
    </div>
  );
}
