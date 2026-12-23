import { isFormAnswer, isLocationAnswer, type UserMessage } from "@sentix-ai/protocol";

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
export function textWithReplyContext(message: Pick<UserMessage, "content" | "replyTo" | "location" | "form">): string {
  const body = textWithForm(message);
  const quoted = typeof message.replyTo?.content === "string" ? message.replyTo.content.trim() : "";
  if (quoted === "") return body;
  // Line breaks inside the quote are flattened so it stays one visibly separate line.
  const flat = quoted.replace(/\s+/g, " ");
  const clipped = flat.length > MAX_REPLY_CONTEXT_CHARS ? `${flat.slice(0, MAX_REPLY_CONTEXT_CHARS)}…` : flat;
  return `In reply to: "${clipped}"\n\n${body}`;
}

/**
 * The text of one user message with the place they shared (`message.location`) written into it, so
 * the model, the stored history and the size and moderation checks all see the same words.
 *
 * The line is built here from the structured, validated field. Whatever a client wrote in `content`
 * is kept as the user's own words, but it is never what tells the model WHERE the user is. A
 * location that is not well formed (out of range, wrong types, an oversized name) is ignored, so a
 * forged field cannot reach the model; it is not an error, because an answer with a bad place is
 * already refused earlier when a question was waiting.
 *
 * Coordinates are personal data. This text goes to the model and the conversation history, which
 * is the point of asking, but it is deliberately not put into any event the server emits.
 *
 * @param message - The user's message from the turn request.
 * @returns `message.content` unchanged when no valid place was shared; otherwise the content (when
 *   it has any) followed by a line such as `Shared location: 12.9716, 77.5946 (Cafe Roma, 12 Main St)`.
 */
export function textWithLocation(message: Pick<UserMessage, "content" | "location">): string {
  if (!isLocationAnswer(message.location)) return message.content;
  const { latitude, longitude, name, address } = message.location;
  // Visitor-supplied text goes on one line, so a name cannot start a fake instruction on the next.
  const flat = (text: string | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();
  const place = [flat(name), flat(address)].filter((part) => part !== "").join(", ");
  const line = `Shared location: ${latitude}, ${longitude}${place === "" ? "" : ` (${place})`}`;
  return message.content.trim() === "" ? line : `${message.content}\n${line}`;
}

/**
 * The text of one user message with the answers to a form (`message.form`) written into it, after
 * the shared place when there is one. Same stance as `textWithLocation`: the lines are built here
 * from the structured field, never from what the client wrote in `content`, and a field that is
 * not a well-formed `FormAnswer` is ignored. By the time a form was asked, the server has already
 * refused any key the form did not ask for (`validateAnswer`), so this writes exactly what passed.
 *
 * The values are the visitor's own words, so each goes on one line, which keeps one answer from
 * pretending to be a second field or an instruction. Keys are the form author's own identifiers.
 *
 * Form answers are personal data, handled like a location: the model and the stored history see
 * them (the point of asking), no server event carries them.
 *
 * @param message - The user's message from the turn request.
 * @returns `textWithLocation(message)` when no valid form answer came with it; otherwise that text
 *   followed by `Submitted form: email: me@example.com; days: Mon, Tue`.
 */
export function textWithForm(message: Pick<UserMessage, "content" | "location" | "form">): string {
  const body = textWithLocation(message);
  if (!isFormAnswer(message.form)) return body;
  const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
  const parts = Object.entries(message.form).map(([key, value]) => `${key}: ${Array.isArray(value) ? value.map(flat).join(", ") : flat(value)}`);
  if (parts.length === 0) return body;
  const line = `Submitted form: ${parts.join("; ")}`;
  return body.trim() === "" ? line : `${body}\n${line}`;
}
