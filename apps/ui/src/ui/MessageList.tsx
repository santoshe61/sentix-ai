import { h } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import type { WidgetState } from "../state.js";
import type { OptimizedAttachment } from "../attachment-optimize.js";
import { AgentAvatar, MessageItem } from "./MessageItem.js";
import { computeScrollTop, findScrollAnchorIndex } from "../scroll-anchor.js";

/** Space kept above the newest bot message when a tall message stops the auto-scroll at its top. */
const ANCHOR_MARGIN_PX = 8;

interface MessageListProps {
  transcript: WidgetState["transcript"];
  agentIdentity: WidgetState["agentIdentity"];
  primaryColor: string;
  onAnswerBlock: (itemId: string, value: unknown, displayText: string, files?: OptimizedAttachment[]) => void | Promise<void>;
  /** Lets the host's `FormEvent` listeners change the picked files before they are processed. */
  onReviewFiles?: (itemId: string, files: File[]) => Promise<File[]>;
  /** A bot link was clicked; return `true` to stop the browser following it (`LinkEvent`). */
  onLinkClick?: (link: { url: string; label: string; newTab: boolean; display: "button" | "text" }) => boolean;
  /** `features.attachments`, forwarded from `Window.tsx` down to `MessageItem`'s
   *  `AttachmentCard` — see that component's doc comment. */
  attachments?: AttachmentsFeatureConfig;
  /** "Try again" on a retryable error bubble. */
  onRetry?: (itemId: string) => void;
  /** `i18n.strings`, for the texts `MessageItem` owns. */
  strings?: Record<string, string>;
  /** Show the "typing…" dots after the last item: a turn is running and nothing has answered yet. */
  typing?: boolean;
  typingLabel?: string;
}

/** Scrollable message area — matches the message-list block in
 *  `design/phase1-wireframes/Main.dc.html`. Auto-scrolls to the newest item on every transcript
 *  change, the usual "stick to bottom" behavior — except that it never scrolls past the top of
 *  the newest bot message, so a long reply stays readable from its first line. */
export function MessageList({ transcript, agentIdentity, primaryColor, onAnswerBlock, onReviewFiles, onLinkClick, attachments, onRetry, strings, typing, typingLabel }: MessageListProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    // Scroll toward the bottom (the usual "stick to newest" behaviour), but never so far that
    // the START of the newest bot message leaves the viewport. A long reply used to jump to its
    // last line and force the reader to scroll back up to where it began; now the scroll stops
    // at the top of the reply and the reader scrolls down on their own.
    //
    // By the time this effect runs the DOM mutation has already committed, so scrollHeight and
    // the anchor's position already reflect the new, possibly-taller content. Depending on the
    // whole `transcript` array (not `.length`) also catches height-changing updates that don't
    // add/remove an item — e.g. streamed text growing, or a ui_block flipping from its
    // interactive form to its shorter "answered · locked" summary. While a reply streams, the
    // anchor stays put, so the view holds at the top of the reply once it outgrows the window.
    const anchorIndex = findScrollAnchorIndex(transcript);
    const anchor = anchorIndex >= 0 ? (el.children[anchorIndex] as HTMLElement | undefined) : undefined;
    if (!anchor) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    // Position of the anchor inside the scrolled content: its offset from the container's
    // visible top, plus how far the container is already scrolled.
    const anchorTop = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    el.scrollTop = computeScrollTop({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, anchorTop, margin: ANCHOR_MARGIN_PX });
  }, [transcript, typing]);

  return (
    <div class="sentix-message-list" ref={listRef}>
      {transcript.map((item) => (
        // One wrapper per item so the DOM children line up 1:1 with the transcript (an item
        // kind that renders nothing still leaves an empty wrapper), which is what lets the
        // effect above find the anchor by index. A plain block wrapper changes no layout: the
        // rows inside already fill the width.
        <div key={item.id} class="sentix-item">
          <MessageItem item={item} agentIdentity={agentIdentity} primaryColor={primaryColor} onAnswerBlock={onAnswerBlock} onReviewFiles={onReviewFiles} onLinkClick={onLinkClick} attachments={attachments} onRetry={onRetry} strings={strings} />
        </div>
      ))}
      {typing && (
        // Last child on purpose: the scroll effect finds items by index, and this is never one.
        <div class="sentix-row sentix-row-agent sentix-typing" role="status" aria-label={typingLabel}>
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="sentix-status-row">
            <span class="sentix-status-dots"><span /><span /><span /></span>
          </div>
        </div>
      )}
    </div>
  );
}
