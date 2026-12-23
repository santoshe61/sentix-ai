import type { ServerResponse } from "node:http";
import type { ChannelAdapter } from "@sentix-ai/types";
import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import { validationError } from "../errors/chat-error.js";

/**
 * `ChannelAdapter` for the native Web protocol — the transport described in
 * the design doc → "## Turn lifecycle": `POST /chat` with a **streamed response body**,
 * not `EventSource` (can't carry the POST body a turn request needs). The wire framing chosen
 * here (`data: <json>\n\n`, borrowed from SSE) is a *format* detail only — "optionally framed as
 * text/event-stream if convenient," per the same doc — the client still reads it via
 * `fetch()` + a `ReadableStream` reader, manually splitting on the frame boundary, never via the
 * real `EventSource` API.
 */
export class WebChannelAdapter implements ChannelAdapter<ServerResponse> {
  async ingest(rawPayload: unknown): Promise<ChatTurnRequest> {
    if (!isChatTurnRequest(rawPayload)) {
      throw validationError("invalid_turn_request", "Request body is not a well-formed ChatTurnRequest");
    }
    return rawPayload;
  }

  async send(event: ChatStreamMessage, target: ServerResponse): Promise<void> {
    target.write(`data: ${JSON.stringify(event)}\n\n`);
  }
}

/** Minimal structural check — not full schema validation (no schema library for wire-level
 *  request shapes in this pass, matching the project's "almost no external dependencies" rule
 *  for anything short of the tool-parameter case that specifically justified adopting Zod).
 *  Catches a malformed/garbage request body; does not validate every optional field. */
function isChatTurnRequest(value: unknown): value is ChatTurnRequest {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (typeof v.conversationId !== "string" || typeof v.turnId !== "string") return false;
  if (!v.message || typeof v.message !== "object") return false;
  const message = v.message as Record<string, unknown>;
  if (typeof message.content !== "string" || (message.source !== "user" && message.source !== "programmatic")) return false;
  // `replyTo`, when sent, must be `{ content: string }`; the turn pipeline then clips and
  // moderates it like the user's own text.
  if (message.replyTo !== undefined) {
    const replyTo = message.replyTo as Record<string, unknown> | null;
    if (!replyTo || typeof replyTo !== "object" || typeof replyTo.content !== "string") return false;
  }
  if (v.attachments !== undefined && !isAttachmentMetadataArray(v.attachments)) return false;
  return true;
}

/** Same "minimal structural check, not full schema validation" stance as `isChatTurnRequest`
 *  itself — enough to catch a malformed/garbage `attachments` array, not a substitute for the
 *  Gateway's own trust boundary around what actually reaches a tool. */
function isAttachmentMetadataArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof (entry as Record<string, unknown>).id === "string" &&
        typeof (entry as Record<string, unknown>).filename === "string" &&
        typeof (entry as Record<string, unknown>).mimeType === "string" &&
        typeof (entry as Record<string, unknown>).size === "number",
    )
  );
}
