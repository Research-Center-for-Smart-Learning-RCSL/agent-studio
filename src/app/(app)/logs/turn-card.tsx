"use client";
import { useState } from "react";
import Link from "next/link";
import { Button, Tag } from "antd";
import { useI18n } from "@/lib/i18n-client";
import { agentWhere, durationText, hasMedia, wallClock } from "@/lib/logs-format";
import type { Turn } from "@/lib/logs-types";
import { TurnExtras } from "./curation";
import { MediaList, AgentLine, MessageText, RuntimeTag, StatusTag, Uploads } from "./logs-ui";
import styles from "./logs.module.css";

/** The page of one conversation; `search` carries the list's filters so the list beside it stays as it was. */
export function conversationHref(id: string, turn?: string, options: { search?: string; base?: string } = {}) {
  const params = new URLSearchParams(options.search ?? "");
  if (turn) params.set("turn", turn);
  else params.delete("turn");
  const query = params.toString();
  return `${options.base ?? "/logs/conversations"}/${encodeURIComponent(id)}${query ? `?${query}` : ""}`;
}

/** One exchange: what the user said, then the reply. */
export function TurnCard({ turn, highlight = false, query = "", showConversation = false, openHref }: { turn: Turn; highlight?: boolean; query?: string; showConversation?: boolean; openHref?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState<string[] | null>(null);
  // A robot turn's media are the attachments the tablet sent; any other turn's came with the reply.
  const fromUser = turn.endpoint === "robot";
  const userMedia = fromUser ? turn.media : null;
  const replyMedia = fromUser ? null : turn.media;
  const touches = turn.touches ?? [];
  const replies = turn.output_parts && turn.output_parts.length > 1
    ? turn.output_parts
    : turn.output_text != null && turn.ended_at ? [{ at: turn.ended_at, text: turn.output_text }] : [];
  const timeline = replies.length > 1 || (touches.length > 0 && replies.length > 0)
    ? [...touches.map((x) => ({ ...x, touch: true })), ...replies.map((x) => ({ ...x, touch: false }))]
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    : null;
  return (
    <article className={`${styles.turn}${highlight ? ` ${styles.highlight}` : ""}`} id={`turn-${turn.id}`}>
      <header className={styles.meta}>
        <time dateTime={turn.started_at}>{wallClock(turn.started_at)}</time>
        {turn.conversation_seq != null && <span>{t("第 {0} / {1} 則", [turn.conversation_seq, turn.conversation_turns])}</span>}
        <StatusTag status={turn.status} />
        {turn.latency_ms != null && <span>{durationText(turn.latency_ms)}</span>}
        <RuntimeTag endpoint={turn.endpoint} robotSerial={turn.robot_serial} robotName={turn.robot_name} />
        <AgentLine agent={turn.agent} platform={turn.agent_platform} title={agentWhere(turn)} />
        {(tags ?? turn.tags).map((tag) => <Tag key={tag}>{tag}</Tag>)}
        {showConversation && turn.conversation && (
          <span className={styles.push}><Link className={styles.open} href={openHref ?? conversationHref(turn.conversation, turn.id)}>{t("在對話中查看")}<span aria-hidden="true"> ›</span></Link></span>
        )}
      </header>
      {(turn.input_text != null || turn.attachments.length > 0 || hasMedia(userMedia)) && (
        <div className={`${styles.bubble} ${styles.user}`}>
          <span className={styles.who}>{t("使用者")}</span>
          {turn.input_text != null && <MessageText text={turn.input_text} query={query} />}
          <Uploads attachments={turn.attachments} />
          <MediaList media={userMedia} />
        </div>
      )}
      {timeline && (
        <>
          {timeline.map((item, i) => (
            <div key={i} className={`${styles.bubble} ${item.touch ? styles.user : styles.assistant}`}>
              <span className={styles.who}>{item.touch ? t("觸碰") : t("助理")}<time className={styles.muted} dateTime={item.at}> {wallClock(item.at)}</time></span>
              <MessageText text={item.text} query={item.touch ? "" : query} />
            </div>
          ))}
          <p className={styles.muted}>
            {touches.length > 0
              ? t("觸碰依時間排列，不一定是後面那段回覆的原因。")
              : t("機器人連續回覆了 {0} 段，期間沒有觸碰紀錄。較早的對話不會有觸碰紀錄。", [replies.length])}
          </p>
        </>
      )}
      {((!timeline && turn.output_text != null) || hasMedia(replyMedia) || turn.control_labels.length > 0) && (
        <div className={`${styles.bubble} ${styles.assistant}`}>
          <span className={styles.who}>
            {t("助理")}
            {turn.ended_at && <time className={styles.muted}> {wallClock(turn.ended_at)}</time>}
          </span>
          {!timeline && turn.output_text != null && <MessageText text={turn.output_text} query={query} />}
          <MediaList media={replyMedia} />
          {turn.control_labels.length > 0 && (
            <div title={t("回覆帶有的控制標籤（例如 TTS OFF），傳送端會把它們從文字中移除")}>
              {turn.control_labels.map((label, i) => <Tag key={i}>[{label}]</Tag>)}
            </div>
          )}
        </div>
      )}
      {turn.error_text && <p className={styles.error}>{turn.error_text}</p>}
      <Button size="small" type="link" onClick={() => setOpen((v) => !v)}>{open ? t("收合標註與錄音") : t("標註與錄音")}</Button>
      {open && <TurnExtras turnId={turn.id} onTags={setTags} />}
    </article>
  );
}
