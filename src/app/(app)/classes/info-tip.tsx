"use client";

import { useId } from "react";
import { Button, Popover } from "antd";
import { ExclamationCircleOutlined } from "@ant-design/icons";
import styles from "./classes.module.css";

/**
 * Details behind a small icon, so the page shows only what a teacher needs at a glance. The text opens on hover and on
 * focus (a tap is a hover on a touch screen); not on click too, which would close what the hover just opened. A screen
 * reader hears it as the button's description, from a copy kept in the page, because the popup is rendered elsewhere
 * and only while open.
 */
export function InfoTip({ label, texts }: { label: string; texts: readonly string[] }) {
  const id = useId();
  return (
    <>
      <Popover
        trigger={["hover", "focus"]}
        placement="bottomLeft"
        content={
          <div className={styles.popover} aria-hidden>
            {texts.map((text) => <p key={text}>{text}</p>)}
          </div>
        }
      >
        <Button type="text" size="small" className={styles.infoButton} icon={<ExclamationCircleOutlined />} aria-label={label} aria-describedby={id} />
      </Popover>
      <span id={id} className={styles.srOnly}>{texts.join(" ")}</span>
    </>
  );
}
