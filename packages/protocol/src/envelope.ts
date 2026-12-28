import type { ConversationId, TurnId, TurnSequence, ToolCallId } from "./identifiers.js";
import type { FormAnswer, LocationAnswer, UiBlock } from "./ui-schema.js";
import type { ChatError } from "./error.js";
import type { SignedMessage } from "./transcript.js";

export interface TextEvent {
  type: "text";
  content: string;
  /**
   * Optional muted second line shown with the message (guidance, an example, a caveat). Plain
   * text and display-only: it is not part of the conversation history the model sees and not
   * covered by `signed`. Text-only channels send it as its own line under the message.
   */
  hint?: string;
  /**
   * Present only in client-held-history mode (no `storageAdaptor` configured — see
   * the design doc → "## Decision: who holds conversation history across turns") — the
   * signed envelope for this exact message. The client must hold this verbatim and resend it as
   * part of `ChatTurnRequest.transcriptSoFar` on its next turn; the backend verifies the
   * signature on the way back in and drops anything that doesn't check out
   * (`isVerifiedHistoryEntry`, `transcript.ts`). Absent when `storageAdaptor` is configured —
   * the backend holds its own copy there instead, and the client only needs to send a
   * `conversationId` reference.
   */
  signed?: SignedMessage;
}

/**
 * Safe UX metadata authored by the runtime/tool layer, never the model's raw chain-of-thought
 * streamed verbatim — both a privacy concern (unintended leakage) and a trust-model one (see
 * the Trust model decision: reasoning text is untrusted-content surface). `label` is an open
 * string, not a fixed enum — "typing"/"searching" are presets, not the ceiling.
 */
export interface StatusEvent {
  type: "status";
  label: string;
  icon?: string;
}

export interface ToolCallEvent {
  type: "tool_call";
  toolCallId: ToolCallId;
  name: string;
  /** Validated against the tool's own declared input schema by the Execution/Security Gateway
   *  before execute() runs — not this type's job to constrain further. */
  input: unknown;
}

export interface ToolResultEvent {
  type: "tool_result";
  toolCallId: ToolCallId;
  output: unknown;
}

export interface UiEvent {
  type: "ui";
  block: UiBlock;
  /**
   * Same contract as `TextEvent.signed`: present only in client-held-history mode, and only for
   * a block the model needs to remember (a question, an offered file or link). It signs a short
   * plain-text description of the block, so the model still knows on the next turn what a bare
   * answer such as `560001` was answering. The client holds it verbatim and resends it in
   * `transcriptSoFar`. Additive: a widget that ignores it just loses that memory.
   */
  signed?: SignedMessage;
}

/**
 * A one-way notification from the backend to the host page: the user picked a language, their
 * session is no longer valid, a cart changed, anything the application defines. See `signal.ts`
 * for the naming rules, the size limits and the built-in `sentix.*` names. It is not
 * conversation content: it is never shown in the transcript and never reaches the model.
 */
export interface SignalEvent {
  type: "signal";
  /** `sentix.*` is reserved for built-ins; any other name belongs to the host application. */
  name: string;
  /** Plain JSON, at most 4 KiB and 5 levels deep (`signalProblem` enforces both). */
  payload?: unknown;
}

export interface ErrorEvent {
  type: "error";
  error: ChatError;
}

export interface DoneEvent {
  type: "done";
  turnId: TurnId;
}

export type ChatEvent =
  | TextEvent
  | StatusEvent
  | ToolCallEvent
  | ToolResultEvent
  | UiEvent
  | SignalEvent
  | ErrorEvent
  | DoneEvent;

/** One item in the streamed response body for a turn. */
export interface ChatStreamMessage {
  conversationId: ConversationId;
  turnId: TurnId;
  turnSequence: TurnSequence;
  timestamp: string;
  event: ChatEvent;
}

/** `source: "programmatic"` marks a widget-injected message (sendMessage(..., true)) so
 *  backend/prompt construction can tell it apart from something the end user actually typed. */
export type MessageSource = "user" | "programmatic";

export interface UserMessage {
  content: string;
  source: MessageSource;
  /**
   * Present when the user answered an `options` block. `value` is the machine value of the chosen
   * option (`options[].value`), or an array of them when the block was `multiple` (the array is
   * how a server tells a multi answer from a single one). `content` still carries the option
   * labels for display and for servers that predate this field, so an old server just sees the
   * labels as ordinary text.
   *
   * The reserved value `"__start__"` (see `GUIDED_START_VALUE`) asks a guided server to show its
   * start node; an LLM server treats such a turn as an empty message.
   */
  selection?: { value: string | string[] };
  /**
   * True when this message is the user's answer to the question card (`text_input`, `options` or
   * `attachment_request`) the server last sent, as opposed to something typed into the composer.
   * An LLM server then checks the answer against the rules of THAT card, which it remembers itself
   * (never rules the client reports), before the model is called; a failed answer is refused with
   * the reason and the question is asked again. Guided servers do not need it: they always know
   * which node is waiting. Additive: an old server ignores it, an old widget never sends it.
   */
  answer?: boolean;
  /**
   * The earlier message this one replies to, when the user quoted it (WhatsApp's swipe-reply).
   * `content` is the words of the quoted message. A channel fills it from its own copy of what it
   * sent (WhatsApp only tells us the quoted message's id), and an LLM server hands it to the model
   * as a short "In reply to: ..." line in front of the message, so "yes, that one" has something
   * to point at. It is treated as user-typed text: clipped, size-checked and moderated like the
   * message itself. A guided server ignores it. Additive: an old server ignores it too.
   */
  replyTo?: { content: string };
  /**
   * The place the user shared, as the answer to a `location_request` block (or sent on its own,
   * for instance a WhatsApp location message nobody asked for). `content` carries only a short
   * readable note, never the coordinates: a server builds the line the model sees from this
   * field (after checking it), so the numbers a client typed into `content` are never trusted.
   * Personal data: kept out of logs and events. Additive: an old server ignores it.
   */
  location?: LocationAnswer;
  /**
   * The answers of a `form` block, by field key. `content` carries only a short readable note; a
   * server builds the line the model sees from this field (after checking it against the form it
   * sent), so values a client typed into `content` are never trusted. Personal data: kept out of
   * logs and events. Additive: an old server ignores it.
   */
  form?: FormAnswer;
}

/** Reserved `selection.value` a widget sends (with `features.startOnOpen`) to open a guided
 *  conversation without the user having typed anything. */
export const GUIDED_START_VALUE = "__start__";
