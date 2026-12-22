import type { ChatError, ChatStreamMessage, ChatTurnRequest, ResumeResponse } from "@sentix-ai/protocol";
import type { Transport } from "./types.js";

/** How often to re-poll `POST {apiUrl}/chat/:turnId/resume` while its answer is `"running"` —
 *  the endpoint itself is a single JSON response, not a second stream, so catching up on a
 *  still-in-progress turn means asking again after a short wait. Not specified anywhere in
 *  the design doc; picked as a reasonable balance between "notice completion promptly"
 *  and "don't hammer the backend while a slow tool call is still running." */
const RESUME_POLL_INTERVAL_MS = 2000;

/** Gives up after roughly this many polls (~2 minutes at the interval above) rather than
 *  polling forever — a turn that's still "running" this long after its connection dropped is
 *  more likely stuck than merely slow, and the resume record itself expires after 15 minutes
 *  server-side anyway (`apps/api/src/turn/resume.ts`'s `RESUME_TTL_SECONDS`) so indefinite
 *  polling wouldn't even remain meaningful the whole time. */
const MAX_RESUME_ATTEMPTS = 60;

/**
 * The real Phase 4/5 transport, talking to `createChatbotServer()`'s Mounted hosting adapter
 * (`apps/api/src/hosting/mounted-adapter.ts`) over its native Web channel
 * (`apps/api/src/channel/web-channel.ts`). `POST {apiUrl}/chat` returns a **streamed** response
 * body framed as `data: <json>\n\n` per event — borrowed SSE framing, not the real
 * `EventSource` API, since `EventSource` is GET-only and can't carry the POST body a turn
 * request needs (the design doc → "## Turn lifecycle", mirrored by `transport/types.ts`'s
 * own doc comment). Read manually via `fetch()` + a `ReadableStream` reader instead.
 *
 * Resume-on-reconnect: if the stream ends (cleanly or via a thrown read error) without ever
 * having delivered a `done` event, `sendTurn` transparently falls back to polling
 * `POST {apiUrl}/chat/:turnId/resume` until the turn reaches a terminal state, replaying only
 * the events the caller hasn't already seen — from `widget.ts`'s point of view, `sendTurn`'s
 * contract ("resolves once the turn is fully finished, having emitted every event in order") is
 * unchanged; the retry happens entirely inside this class. No caller needs to know a resume
 * happened at all.
 */
export class FetchTransport implements Transport {
  /**
   * @param apiUrl - Base URL of the customer's mounted backend, e.g.
   *   `"https://api.example.com"` — `sendTurn` posts to `${apiUrl}/chat`. No trailing slash
   *   handling beyond a simple strip, since `ChatbotConfigOptions.connection.apiUrl` is
   *   documented as a plain base URL (the design doc → "## frontend").
   * @param resumePollIntervalMs - Overrides `RESUME_POLL_INTERVAL_MS` — exists so tests can
   *   avoid a real multi-second wait per poll; production callers should leave this at its
   *   default.
   */
  constructor(
    private readonly apiUrl: string,
    private readonly resumePollIntervalMs: number = RESUME_POLL_INTERVAL_MS,
  ) {}

  /**
   * `POST {apiUrl}/chat/:turnId/cancel` (B7). `keepalive` lets the request finish even when it is
   * sent while the page is being torn down (`destroy()`). Any failure is swallowed: cancelling is
   * best effort, and the server's own turn budget still bounds a turn that never hears about it.
   */
  async cancelTurn(turnId: string, token: unknown): Promise<void> {
    try {
      await fetch(`${this.apiUrl.replace(/\/+$/, "")}/chat/${encodeURIComponent(turnId)}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
        keepalive: true,
      });
    } catch {
      // Best effort by design; see above.
    }
  }

  async sendTurn(
    request: ChatTurnRequest,
    onEvent: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
    attachmentFiles?: Map<string, File>,
  ): Promise<void> {
    // Plain JSON for the overwhelmingly common no-attachment turn (unchanged from before this
    // parameter existed); multipart only when there's actually a file to carry — no reason to
    // pay the multipart-encoding cost otherwise. `fetch` sets its own `Content-Type` (including
    // the boundary) for a `FormData` body — passing one explicitly here would omit the boundary
    // and break parsing server-side (`apps/api/src/hosting/multipart.ts`'s `extractBoundary`).
    const response = await (attachmentFiles && attachmentFiles.size > 0
      ? fetch(`${this.apiUrl.replace(/\/+$/, "")}/chat`, { method: "POST", body: buildMultipartBody(request, attachmentFiles), signal })
      : fetch(`${this.apiUrl.replace(/\/+$/, "")}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          signal,
        }));

    // A non-2xx response (origin rejected, rate-limited, malformed request, unhandled server
    // exception before the stream started) never reaches web-channel.ts's per-event framing —
    // it's a single JSON `{ error: ChatError }` body instead (mounted-adapter.ts's catch-all and
    // early-return branches). The turn never actually started server-side in this case, so
    // there's nothing to resume — synthesize the error + done pair a real in-stream failure
    // would have produced, same as before.
    if (!response.ok || !response.body) {
      const chatError = await extractChatError(response);
      onEvent(streamMessage(request, { type: "error", error: chatError }));
      onEvent(streamMessage(request, { type: "done", turnId: request.turnId }));
      return;
    }

    // Once the request is accepted, every event this turn produces (live or replayed via
    // resume) flows through this one counting wrapper — `resumeUntilDone` needs to know exactly
    // how many events the caller has already seen so it can skip re-delivering them.
    let emittedCount = 0;
    let sawDone = false;
    const countedOnEvent = (message: ChatStreamMessage): void => {
      onEvent(message);
      emittedCount++;
      if (message.event.type === "done") sawDone = true;
    };

    try {
      await readSseStream(response.body, countedOnEvent);
    } catch (error) {
      // A deliberate cancellation surfaces here as a rejected read too — propagate it as-is
      // rather than treating it as a dropped connection to resume from. `widget.ts`'s own
      // transport-failure `.catch()` already knows to ignore an AbortError.
      if (signal.aborted) throw error;
      // Any other read failure (connection reset, DNS hiccup mid-stream, etc.) — fall through
      // to the resume attempt below using whatever was actually delivered before it broke.
    }

    if (sawDone || signal.aborted) return;

    // The stream ended — whether by a clean-but-premature close or a thrown read error —
    // without ever producing a `done` event. The server's own turn-pipeline guarantees every
    // turn ends in `error` then `done` (`apps/api/src/turn/turn-pipeline.ts`), so this can only
    // mean the connection itself was lost partway through, not that the turn legitimately
    // finished silently. Try to pick back up via resume.
    await this.resumeUntilDone(request, countedOnEvent, signal, () => emittedCount);
  }

  /**
   * Polls `POST {apiUrl}/chat/:turnId/resume` until the turn reaches a terminal state
   * (`"completed"` or `"failed"`), replaying only events beyond `alreadyEmitted()` each time —
   * `ResumeResponse.events` is always the *full* recorded history from the turn's start, not a
   * delta, so the caller-supplied count is what keeps a reconnect from re-showing messages the
   * user already saw live. `"failed"`/`"expired"` synthesize the same error+done pair a live
   * in-stream failure would have produced; running out of `MAX_RESUME_ATTEMPTS` does too, since
   * from the widget's point of view an unresolvable resume and an outright failure look the same
   * (the turn never reached a visible conclusion).
   */
  private async resumeUntilDone(
    request: ChatTurnRequest,
    onEvent: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
    alreadyEmitted: () => number,
  ): Promise<void> {
    const resumeUrl = `${this.apiUrl.replace(/\/+$/, "")}/chat/${encodeURIComponent(request.turnId)}/resume`;

    for (let attempt = 0; attempt < MAX_RESUME_ATTEMPTS; attempt++) {
      if (signal.aborted) return;

      let response: Response;
      try {
        response = await fetch(resumeUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: request.token }),
          signal,
        });
      } catch {
        if (signal.aborted) return;
        // Still can't reach the server — wait and try again, same as a "running" turn would.
        await delay(this.resumePollIntervalMs, signal);
        continue;
      }

      if (!response.ok) {
        onEvent(streamMessage(request, { type: "error", error: await extractChatError(response) }));
        onEvent(streamMessage(request, { type: "done", turnId: request.turnId }));
        return;
      }

      let body: ResumeResponse;
      try {
        body = (await response.json()) as ResumeResponse;
      } catch {
        // A 2xx response that isn't valid JSON is as unusable as not reaching the server at
        // all — treat it the same way rather than letting a parse error crash the whole resume
        // attempt.
        await delay(this.resumePollIntervalMs, signal);
        continue;
      }

      if (body.state === "completed" || body.state === "running") {
        for (const message of (body.events ?? []).slice(alreadyEmitted())) onEvent(message);
        if (body.state === "completed") return; // the last replayed event is already `done`
        await delay(this.resumePollIntervalMs, signal);
        continue;
      }

      if (body.state === "failed") {
        onEvent(streamMessage(request, { type: "error", error: body.error ?? genericResumeFailure() }));
        onEvent(streamMessage(request, { type: "done", turnId: request.turnId }));
        return;
      }

      // "expired" — the resume record's TTL elapsed, or this turnId was never recorded at all
      // (e.g. the very first connection never got far enough for anything to be recorded).
      // Either way, there's nothing left to recover.
      onEvent(streamMessage(request, {
        type: "error",
        error: {
          category: "internal",
          code: "resume_expired",
          message: "Lost the connection and couldn't resume this reply — the resume window expired.",
          retryable: true,
        },
      }));
      onEvent(streamMessage(request, { type: "done", turnId: request.turnId }));
      return;
    }

    // Exhausted every attempt without reaching a terminal state.
    onEvent(streamMessage(request, {
      type: "error",
      error: {
        category: "internal",
        code: "resume_timed_out",
        message: "Lost the connection and gave up trying to resume this reply.",
        retryable: true,
      },
    }));
    onEvent(streamMessage(request, { type: "done", turnId: request.turnId }));
  }
}

/**
 * Builds the `FormData` body for a turn that carries attachments — one `"request"` field (the
 * turn's JSON, exactly what the plain-JSON path would have sent as the whole body) plus one
 * file part per attachment, named by its own `id` so `mounted-adapter.ts`'s multipart parser can
 * match bytes back to `request.attachments`' metadata with a plain lookup, no positional
 * correlation to get wrong (`AttachmentMetadata.id`'s own doc comment, `@sentix-ai/protocol`).
 */
function buildMultipartBody(request: ChatTurnRequest, attachmentFiles: Map<string, File>): FormData {
  const form = new FormData();
  form.append("request", JSON.stringify(request));
  for (const [id, file] of attachmentFiles) form.append(id, file, file.name);
  return form;
}

/**
 * Reads `body` as SSE-framed (`data: <json>\n\n`) `ChatStreamMessage`s, calling `onEvent` for
 * each in order. Resolves once the stream ends (naturally or prematurely — the caller
 * distinguishes those by whether it ever saw a `done` event); rejects if the underlying read
 * itself throws (connection reset, etc.) — the caller decides what a thrown read means, this
 * function only knows how to parse frames.
 */
async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (message: ChatStreamMessage) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE-style frames are separated by a blank line — see web-channel.ts's `send()`. A frame
    // may arrive split across multiple `read()` chunks, so only consume complete frames and
    // leave any trailing partial frame in `buffer` for the next chunk.
    let boundary: number;
    while ((boundary = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const payload = frame.startsWith("data: ") ? frame.slice("data: ".length) : frame;
      if (!payload) continue;
      try {
        onEvent(JSON.parse(payload) as ChatStreamMessage);
      } catch {
        // A malformed frame is dropped rather than aborting the whole turn — matches
        // `handleStreamMessage`'s own "unrecognized event type is silently ignored" stance for
        // forward compatibility (the design doc → "## Protocol versioning &
        // compatibility").
      }
    }
  }
}

/** Resolves after `ms` milliseconds, or immediately if `signal` is already/becomes aborted —
 *  same cooperative-cancellation shape as `mock-transport.ts`'s own `delay` helper, duplicated
 *  rather than shared since it's four lines and pulling it into `types.ts` for two callers isn't
 *  worth the indirection. */
function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

/** Builds one `ChatStreamMessage` envelope around a locally-synthesized event — `turnSequence:
 *  -1` marks it as never having come from the server's own sequence counter, matching the same
 *  convention `widget.ts`'s own transport-failure `.catch()` handler already uses. */
function streamMessage(request: ChatTurnRequest, event: ChatStreamMessage["event"]): ChatStreamMessage {
  return {
    conversationId: request.conversationId,
    turnId: request.turnId,
    turnSequence: -1,
    timestamp: new Date().toISOString(),
    event,
  };
}

function genericResumeFailure(): ChatError {
  return { category: "internal", code: "resume_failed", message: "The turn failed and no further detail was recorded.", retryable: true };
}

/** Best-effort extraction of the server's own `ChatError` from a non-2xx JSON body
 *  (`{ error: ChatError }`, per every early-return branch in `mounted-adapter.ts`) — falls back
 *  to a generic error describing just the HTTP status if the body isn't there or isn't JSON. */
async function extractChatError(response: Response): Promise<ChatError> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "error" in body) {
      return (body as { error: ChatError }).error;
    }
  } catch {
    // Non-JSON or empty body — fall through to the generic error below.
  }
  return {
    category: "internal",
    code: "transport_failure",
    message: `Request failed (${response.status})`,
    retryable: response.status === 429 || response.status >= 500,
  };
}
