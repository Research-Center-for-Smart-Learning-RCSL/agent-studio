"use client";

import { useId } from "react";
import { Button, Popover } from "antd";
import { ExclamationCircleOutlined } from "@ant-design/icons";
import styles from "./classes.module.css";

/**
 * Details behind a small icon, so the page shows only what a teacher needs at a glance. The text opens on hover and on
 * focus (a tap is a hover on a touch screen); not on click too, which would close what the hover just opened. A screen
 * reader hears it as the button's description, from a copy kept in the page, because the popup is rendered elsewhere
 * and only while open. That copy is `hidden`, not merely off screen: the tip sits in headings and legends, whose
 * names would otherwise take in the whole text, and a description may point at hidden content.
 */
export function InfoTip({ label, texts }: { label: string; texts: readonly string[] }) {
  const id = useId();
  return (
    <>
      <Popover
        trigger={["hover", "focus"]}
        placement="bottomLeft"
        // On a phone no side of the button has room for the popup: it slides along the edge and never outgrows the screen.
        align={{ overflow: { adjustX: true, shiftX: true } }}
        styles={{ root: { maxWidth: "calc(100vw - 24px)" } }}
        content={
          <div className={styles.popover} aria-hidden>
            {texts.map((text) => <p key={text}>{text}</p>)}
          </div>
        }
      >
        {/* Never disabled: a disabled form (an archived class) must still explain itself. */}
        <Button type="text" size="small" disabled={false} className={styles.infoButton} icon={<ExclamationCircleOutlined />} aria-label={label} aria-describedby={id} />
      </Popover>
      <span id={id} hidden>{texts.join(" ")}</span>
    </>
  );
}
