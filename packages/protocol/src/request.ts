import type { ConversationId, TurnId } from "./identifiers.js";
import type { UserMessage } from "./envelope.js";
import type { TranscriptEntry } from "./transcript.js";

/**
 * Wire-level metadata for one file attached to a turn — never the file's bytes themselves. Per
 * the design doc → "## Attachments", delivery rides multipart, not inline-base64-in-JSON:
 * this metadata travels in the JSON `ChatTurnRequest` (as the `request` field of the multipart
 * body), and `id` is exactly the multipart form-field name of that same attachment's own file
 * part, so the backend can match metadata to bytes by a simple lookup instead of positional
 * ordering or a second correlation scheme.
 */
export interface AttachmentMetadata {
  /** Correlates this entry to its file part in the multipart request body. Client-generated,
   *  unique within one turn only — not a durable identifier beyond it. */
  id: string;
  filename: string;
  /** Client-declared — UX only, never a security guarantee. A `processAttachment` handler must
   *  independently verify a file's real type/content, never trust this field as fact (same
   *  "trust boundary" the design doc draws for the composer's own `accept` restriction).
   *  `apps/api/src/guardrails/attachment-security.ts` independently checks this against the
   *  file's actual magic bytes before the turn is even accepted. */
  mimeType: string;
  size: number;
  /**
   * Present only when the widget's client-side optimization actually changed this file from
   * what the user picked (re-encoded image, recompressed PDF, or a customer's own
   * `attachmentCompressor`) — describes the *original*, unsent file, not the one riding along in
   * this request. Lets the agent know more detail exists (useful when OCR/fine detail matters
   * and the optimized version may have lost it) without shipping the original's bytes up front;
   * see the `requestOriginalAttachment` tool (`apps/api/src/agent-runtime/
   * request-original-attachment-tool.ts`) and `RequestOriginalAttachmentBlock`
   * (`ui-schema.ts`) for how the agent can ask for it. `width`/`height` are best-effort (only
   * ever populated for images, and only when the browser could decode the original) — their
   * absence isn't itself a signal of anything.
   */
  original?: {
    size: number;
    width?: number;
    height?: number;
    format: string;
  };
}

/**
 * POST /chat body — a streamed response body follows (see envelope.ts ChatStreamMessage),
 * not a literal EventSource; `POST` can't use EventSource's GET-only reconnect anyway.
 *
 * `transcriptSoFar` is present only in client-held history mode (no storageAdaptor
 * configured). When a storageAdaptor is configured, the backend loads its own copy by
 * `conversationId` instead — the client sends a reference, not the full transcript.
 */
export interface ChatTurnRequest {
  conversationId: ConversationId;
  turnId: TurnId;
  message: UserMessage;
  transcriptSoFar?: TranscriptEntry[];
  /** Opaque, unverified by us — forwarded as-is into tool execution context. Any shape:
   *  string, number, object, array; null means no auth / logout. */
  token?: unknown;
  /** BCP-47 tag from the widget's `i18n.locale` config, sent on every turn. No dedicated
   *  backend i18n interface — system prompt assembly appends a "respond in {locale}"
   *  instruction from this field, nothing else changes. */
  locale?: string;
  /** The `ui` block kinds this client can draw beyond the original set (today: `"media"`). A
   *  widget that has `media` support lists it; one that predates it sends nothing, which is how a
   *  server that opted in (`GuidedServerConfig.legacyMediaFallback`) knows to also send the link as
   *  text. Absent means "unknown", never "supports nothing". */
  uiKinds?: string[];
  /** Present only when this turn carries one or more attachments — absent, not an empty array,
   *  for the overwhelmingly common no-attachment turn. Metadata only; see `AttachmentMetadata`'s
   *  own doc comment for where the actual bytes travel. */
  attachments?: AttachmentMetadata[];
}

export type ResumeState = "running" | "completed" | "failed" | "expired";

/** Authenticated and authorized exactly like the original turn — never assumed still valid. */
export interface ResumeRequest {
  turnId: TurnId;
  token?: unknown;
}

export interface ResumeResponse {
  state: ResumeState;
  /** Present when state is "running" or "completed" — the events to replay/continue with. */
  events?: import("./envelope.js").ChatStreamMessage[];
  /** Present when state is "failed". */
  error?: import("./error.js").ChatError;
}

export interface RatingSubmission {
  conversationId: ConversationId;
  score: 1 | 2 | 3 | 4 | 5;
  feedback?: string;
}

/**
 * The body of `POST /chat/rating`: a `RatingSubmission` plus the caller's `token` (the same one a
 * turn carries). The token is only used to prove the caller owns a conversation that belongs to a
 * verified user; it is never stored or put in the `rating` event. Optional and additive: a
 * conversation nobody owns (no `verifyAuth`, or an anonymous visitor) needs none.
 */
export interface RatingRequest extends RatingSubmission {
  token?: unknown;
}
