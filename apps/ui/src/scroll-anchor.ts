import type { TranscriptItem } from "./state.js";

/**
 * Finds the transcript item the message list should keep in view when the transcript changes.
 *
 * The rule is "follow the newest content, but never push the *start* of the newest bot
 * message out of the viewport". A reply is often several items in a row (a text bubble followed
 * by an options card, a status row, an error...), so the anchor is the **first item of the
 * trailing run of non-user items**. If the newest item is the user's own message the run has
 * length one and the anchor is that message — a short bubble, so "scroll to the bottom" and
 * "keep its top visible" are the same thing.
 *
 * @param transcript The widget transcript, oldest first.
 * @returns The index of the anchor item, or `-1` when the transcript is empty.
 */
export function findScrollAnchorIndex(transcript: readonly TranscriptItem[]): number {
  if (transcript.length === 0) return -1;
  let index = transcript.length - 1;
  // A user message is its own anchor; nothing before it belongs to the same run.
  if (transcript[index]?.kind === "user_text") return index;
  // Walk back over the consecutive bot-side items (text, cards, status, notices, errors),
  // stopping at the user message that started this turn.
  while (index > 0 && transcript[index - 1]?.kind !== "user_text") index -= 1;
  return index;
}

/** Inputs for {@link computeScrollTop}; all values are CSS pixels of the scroll container. */
export interface ScrollGeometry {
  /** Total height of the scrollable content (`scrollHeight`). */
  scrollHeight: number;
  /** Height of the visible area (`clientHeight`). */
  clientHeight: number;
  /** Distance from the top of the scrollable content to the top of the anchor item. */
  anchorTop: number;
  /** Breathing room kept above the anchor so its first line is not flush with the edge. */
  margin: number;
}

/**
 * Works out where the message list should be scrolled to.
 *
 * Normally that is the very bottom (the usual "stick to newest" behaviour). When the anchor
 * item is so tall that the bottom would hide its first line, scrolling stops at the anchor's top
 * instead — the reader sees the start of the message and scrolls down on their own. The result
 * is the smaller of the two, clamped to zero.
 *
 * @param geometry The measurements described on {@link ScrollGeometry}.
 * @returns The `scrollTop` to apply.
 */
export function computeScrollTop(geometry: ScrollGeometry): number {
  const bottom = geometry.scrollHeight - geometry.clientHeight;
  const anchor = geometry.anchorTop - geometry.margin;
  return Math.max(0, Math.min(bottom, anchor));
}
