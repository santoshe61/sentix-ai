import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";

/**
 * What `ChatbotWidgetImpl` needs from a transport, independent of how a turn's events actually
 * arrive. Phase 3 ships exactly one implementation (`MockTransport`); Phase 4/5's real
 * SSE/WebSocket transport implements this same interface, so no component in `src/ui/` or
 * `widget.ts` changes when the mock is swapped for the real thing — see
 * the design doc → "Phase 3 — Frontend with mock transport" → "Phase 4 — Agent runtime
 * + backend".
 */
export interface Transport {
  /**
   * Sends one turn and streams back its events as they occur.
   * @param request - The turn request, already assembled by `ChatbotWidgetImpl` (conversationId,
   *   turnId, message, locale, token — see `ChatTurnRequest`). Its own `attachments` field (if
   *   present) is metadata only — the matching raw bytes are `attachmentFiles` below.
   * @param onEvent - Invoked once per `ChatStreamMessage` as it arrives, in order. The final
   *   invocation for a turn always carries a `done` event, mirroring the real transport's
   *   streamed-response contract (the design doc → "## Turn lifecycle").
   * @param signal - Aborts the turn when the caller (e.g. `resetConversation()`, or a new turn
   *   superseding an in-flight one) needs to cancel — same cooperative-cancellation contract as
   *   `ToolExecutionContext.signal`.
   * @param attachmentFiles - Present only when this turn carries attachments, keyed by the same
   *   `id`s as `request.attachments` — a real transport (`FetchTransport`) sends these as
   *   multipart file parts named by their id; `MockTransport` has no real backend to upload to
   *   and ignores this parameter entirely. Trailing and optional so every existing call site
   *   (and `MockTransport`'s own narrower implementation signature) keeps working unchanged.
   */
  sendTurn(
    request: ChatTurnRequest,
    onEvent: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
    attachmentFiles?: Map<string, File>,
  ): Promise<void>;

  /**
   * Tells the server to stop a turn that is still running (B7). Optional: `MockTransport` has no
   * server. Called by the widget on reset, end chat and destroy, in addition to aborting the local
   * `signal`, because closing the connection alone must NOT stop a turn on the server (that is
   * what lets a dropped connection resume). Best effort: it never throws, and the widget does not
   * wait for it.
   *
   * @param turnId - The in-flight turn to stop.
   * @param token - The same opaque auth token the turn was sent with, so the server can check the
   *   caller owns the conversation.
   */
  cancelTurn?(turnId: string, token: unknown): Promise<void>;
}
