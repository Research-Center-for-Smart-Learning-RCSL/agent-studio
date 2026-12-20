"use client";

import { useEffect, useState } from "react";
import { Alert } from "antd";
import { useI18n } from "@/lib/i18n-client";
import { MAX_THRESHOLD } from "@/lib/class-settings-input";
import { lightRanges } from "@/lib/class-report";
import { rangeText, rangesSummary, statusLabels } from "@/lib/class-status-text";
import { StatusTag } from "./status-tag";
import styles from "../classes.module.css";

/** Whole numbers from 0 to MAX_THRESHOLD, the second not below the first: what the server accepts. */
export const validPair = (red: unknown, yellow: unknown): [number, number] | null =>
  Number.isInteger(red) && Number.isInteger(yellow) && (red as number) >= 0 && (yellow as number) >= (red as number) && (yellow as number) <= MAX_THRESHOLD
    ? [red as number, yellow as number]
    : null;

/** The value once it has stopped changing for `ms`, so a live region speaks once per edit and not on every keystroke. */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * What each status will cover with the thresholds as typed, before they are saved. The live region is one element that
 * stays mounted and only changes its text: a region inserted afresh is announced unreliably.
 */
export function RangesPreview({ red, yellow }: { red: unknown; yellow: unknown }) {
  const { t } = useI18n();
  const pair = validPair(red, yellow);
  const invalid = t("請先輸入有效的門檻，才能看到各狀態的範圍。");
  const announced = useSettled(pair ? rangesSummary(pair[0], pair[1], t) : invalid, 600);
  const ranges = pair ? lightRanges(pair[0], pair[1]) : null;
  const labels = statusLabels(t);
  return (
    <div>
      {ranges ? (
        // role="list": Safari drops list semantics from a list styled without markers.
        <ul role="list" className={styles.ranges} aria-label={t("各狀態的互動次數範圍")}>
          {(["red", "yellow", "green"] as const).map((light) => (
            <li key={light} className={ranges[light] ? styles.range : `${styles.range} ${styles.rangeOff}`}>
              <StatusTag light={light} off={!ranges[light]}>{labels[light]}</StatusTag>
              <span>{rangeText(ranges[light], t)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.hint}>{invalid}</p>
      )}
      <span role="status" className={styles.srOnly}>{announced}</span>
    </div>
  );
}

/** A target of zero makes every student who can be counted meet it, including those who did nothing. */
export function ZeroTargetWarning({ red, yellow }: { red: unknown; yellow: unknown }) {
  const { t } = useI18n();
  if (validPair(red, yellow)?.[1] !== 0) return null;
  return <Alert type="warning" showIcon title={t("達標次數是 0：每位可以統計的學生都會顯示「已達標」，沒有互動的學生也一樣。")} />;
}
