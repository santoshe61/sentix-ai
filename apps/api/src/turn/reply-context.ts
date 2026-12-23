import type { UserMessage } from "@sentix-ai/protocol";

/** Longest quoted text kept. A quote is a pointer ("which message did they mean"), not a second
 *  message, so a long one is cut rather than allowed to dominate the prompt. */
export const MAX_REPLY_CONTEXT_CHARS = 500;

/**
 * The text a turn shows the model for one user message: the message itself, preceded by a short
 * line naming the message it replies to when the user quoted one (`message.replyTo`).
 *
 * The same string is what the size gate and the moderation check look at, so a quote cannot be a
 * way around either: `replyTo` is as untrusted as the typed words (a web client can send anything
 * in it; on WhatsApp it is our own copy of what we sent).
 *
 * @param message - The user's message from the turn request.
 * @returns `message.content` unchanged when nothing was quoted; otherwise
 *   `In reply to: "<quoted text>"` and a blank line, then the content. A quote that is empty after
 *   trimming counts as none.
 */
export function textWithReplyContext(message: Pick<UserMessage, "content" | "replyTo">): string {
  const quoted = typeof message.replyTo?.content === "string" ? message.replyTo.content.trim() : "";
  if (quoted === "") return message.content;
  // Line breaks inside the quote are flattened so it stays one visibly separate line.
  const flat = quoted.replace(/\s+/g, " ");
  const clipped = flat.length > MAX_REPLY_CONTEXT_CHARS ? `${flat.slice(0, MAX_REPLY_CONTEXT_CHARS)}…` : flat;
  return `In reply to: "${clipped}"\n\n${message.content}`;
}
