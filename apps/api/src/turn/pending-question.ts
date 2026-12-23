import {
  isUiBlock,
  validateAnswer,
  type AnswerIssue,
  type ChatTurnRequest,
  type UiBlock,
} from "@sentix-ai/protocol";
import type { Store } from "@sentix-ai/types";

/**
 * Remembers, on the server, the last question card (`text_input`, `options`,
 * `attachment_request`, `location_request` or `form`) an LLM turn sent to a conversation, so the visitor's answer can be checked
 * against THAT card's rules before the model is called.
 *
 * Why the server keeps its own copy: the rules (`required`, `validations`, the offered options)
 * came from a tool the server trusts, while the answer comes from a browser it does not. Checking
 * against anything the client reports would prove nothing, so the check uses only what the server
 * itself sent. (Guided servers do not need this module: the engine already knows which node is
 * waiting for an answer.)
 *
 * It lives in the shared `Store`, so any process serving the conversation sees the same question,
 * and it expires on its own like the other per-conversation counters.
 */

/** Block kinds that ask the visitor for something and so can be answered. */
const QUESTION_KINDS = new Set(["text_input", "options", "attachment_request", "location_request", "form"]);

/** How long a question is remembered. A day is far longer than a visitor takes to answer, and the
 *  entry is replaced by the next question or removed by a valid answer well before then. */
const QUESTION_TTL_SECONDS = 24 * 60 * 60;

/** `Store` key of a conversation's pending question. */
function questionKey(conversationId: string): string {
  return `pendingQuestion:${conversationId}`;
}

/** True for a block the visitor is expected to answer. */
export function isQuestionBlock(block: UiBlock): boolean {
  return QUESTION_KINDS.has(block.kind);
}

/**
 * Remembers `block` as the question the conversation is waiting on, replacing any earlier one: a
 * new question supersedes an unanswered older one, the same way the widget shows only the newest.
 * @param store - The server's shared `Store`.
 * @param conversationId - The conversation the block was sent to.
 * @param block - The block exactly as sent to the widget.
 */
export async function rememberQuestion(store: Store, conversationId: string, block: UiBlock): Promise<void> {
  await store.set(questionKey(conversationId), block, QUESTION_TTL_SECONDS);
}

/** Forgets the pending question (it was answered). */
export async function forgetQuestion(store: Store, conversationId: string): Promise<void> {
  await store.delete(questionKey(conversationId));
}

/**
 * The value `message` carries as an answer to `block`.
 *
 * - `options`: `selection.value` (one string, or an array for a `multiple` card). A message with no
 *   selection falls back to its text, which then has to be an option value to pass.
 * - `attachment_request`: the declared size of every attached file. The bytes themselves are
 *   verified separately (`verifyAttachments`) before this runs.
 * - `location_request`: `message.location` (the place), never the message text.
 * - `form`: `message.form` (the answers by field key), never the message text.
 * - everything else: the message text.
 */
function answerValueOf(block: UiBlock, request: ChatTurnRequest): unknown {
  switch (block.kind) {
    case "options":
      return request.message.selection?.value ?? request.message.content;
    case "attachment_request":
      return (request.attachments ?? []).map((file) => ({ size: file.size }));
    case "location_request":
      // The structured place, never the text: `validateAnswer` checks its ranges.
      return request.message.location;
    case "form":
      // The structured answers by field key, never the text: `validateAnswer` checks each field.
      return request.message.form;
    default:
      return request.message.content;
  }
}

/**
 * Checks a turn that says it answers a question against the question the server sent.
 *
 * @param store - The server's shared `Store`.
 * @param request - The turn. Only a message with `answer: true` is looked at; anything else (a
 *   typed message, a programmatic one) is never held back by a pending question.
 * @returns `null` when the turn may go on: it is not an answer, there is no pending question (it
 *   expired, or the model never asked one), or the answer passes (the question is then forgotten).
 *   Otherwise the question and the rule the answer broke, and the question stays pending.
 */
export async function checkPendingAnswer(
  store: Store,
  request: ChatTurnRequest,
): Promise<{ question: UiBlock; issue: AnswerIssue } | null> {
  if (request.message.answer !== true || request.message.source !== "user") return null;

  const stored = await store.get(questionKey(request.conversationId));
  // A store that hands back something that is no longer a valid block (a corrupted or
  // hand-edited entry) is treated as "no question": the turn proceeds as a normal message.
  if (!isUiBlock(stored) || !isQuestionBlock(stored)) return null;

  const issue = validateAnswer(stored, answerValueOf(stored, request));
  if (issue) return { question: stored, issue };

  await forgetQuestion(store, request.conversationId);
  return null;
}
