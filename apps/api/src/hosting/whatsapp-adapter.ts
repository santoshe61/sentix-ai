import crypto from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { AttachmentInput, Store, WhatsAppConfig } from "@sentix-ai/types";
import { WhatsAppChannelAdapter, downloadWhatsAppMedia, extractInboundMessages, verifyWebhookSignature } from "../channel/whatsapp-channel.js";
import { ServerEventBus } from "../server-event-bus.js";

/** Fixed — the customer points their Meta App Dashboard webhook subscription (and whatever
 *  reverse proxy sits in front of this handler) at this exact path. Not configurable: same "one
 *  well-known path per channel" shape `mounted-adapter.ts` uses for `/chat`. */
export const WHATSAPP_WEBHOOK_PATH = "/webhooks/whatsapp";

/** Generous but bounded — Meta's webhook payload is metadata/text only (media rides as a
 *  separate id + short-lived URL, never inlined), so this only needs to comfortably fit a batch
 *  of several inbound text messages, not anything file-sized. */
const MAX_WEBHOOK_BODY_BYTES = 1 * 1024 * 1024;

/** How long a processed message id is remembered for de-duplication — generous relative to
 *  Meta's own redelivery window, matching `execution-gateway.ts`'s `IDEMPOTENCY_TTL_SECONDS`
 *  reasoning (best-effort suppression, not an exactly-once guarantee). */
const DEDUPE_TTL_SECONDS = 60 * 15;

export interface WhatsAppAdapterDeps {
  whatsapp: WhatsAppConfig;
  store: Store;
  events: ServerEventBus;
  /** Same shape `server.ts` already builds for the Mounted adapter — one `runTurn` wrapper
   *  closing over `createChatbotServer`'s config, reused unmodified for both hosting
   *  surfaces/channels (the design doc → "## Channel adapters": "never a fork of the
   *  Agent Runtime"). */
  runTurn: (
    request: ChatTurnRequest,
    emitMessage: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
    attachmentFiles?: Map<string, AttachmentInput>,
  ) => Promise<void>;
}

/**
 * The WhatsApp channel's own HTTP surface — Meta's webhook subscription handshake (`GET`) plus
 * the actual event delivery (`POST`), both at `WHATSAPP_WEBHOOK_PATH`. Deliberately its own
 * `RequestListener`, composed alongside the Mounted adapter's in `server.ts` rather than folded
 * into `mounted-adapter.ts` directly — keeps that already-tested Web-channel router untouched,
 * and mirrors how the two channels already diverge on security mechanism entirely
 * (the design doc → "## CORS & origin security": browser-origin checks don't apply to
 * WhatsApp's server-to-server webhook ingress at all; Meta signature verification does).
 *
 * **Known limitation, not a silently-dropped requirement:** each inbound message's turn runs to
 * completion (model call, tool calls, every outbound send) *before* this handler responds to
 * Meta's webhook POST — there is no background-job infrastructure in this framework to hand the
 * work off to (the design doc's own closed "Explicitly out of scope" list rules that out
 * generally, not specifically for this adapter). A slow turn risks Meta's own webhook delivery
 * timeout. Documented here rather than silently accepted as fine, matching this codebase's
 * "state limitations plainly" pattern elsewhere (e.g. the transcript-signing decision's own
 * documented non-guarantees).
 */
export function createWhatsAppHandler(deps: WhatsAppAdapterDeps): RequestListener {
  const channel = new WhatsAppChannelAdapter(deps.whatsapp.accessToken, deps.whatsapp.phoneNumberId);

  return (req, res) => {
    void handleRequest(req, res).catch((caught) => {
      deps.events.emit("audit", {
        conversationId: "whatsapp",
        turnId: "whatsapp",
        toolCallId: "whatsapp",
        decision: "denied",
        detail: `Unhandled WhatsApp webhook error: ${caught instanceof Error ? caught.message : String(caught)}`,
      });
      if (!res.headersSent) res.writeHead(500);
      if (!res.writableEnded) res.end();
    });
  };

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://internal");
    if (url.pathname !== WHATSAPP_WEBHOOK_PATH) {
      res.writeHead(404);
      res.end();
      return;
    }

    if (req.method === "GET") {
      handleVerification(url, res);
      return;
    }
    if (req.method === "POST") {
      await handleEvent(req, res);
      return;
    }
    res.writeHead(405);
    res.end();
  }

  /** Meta's one-time webhook subscription check — `hub.mode=subscribe` + a `hub.verify_token`
   *  that must match `whatsapp.verifyToken`, answered by echoing `hub.challenge` back verbatim. */
  function handleVerification(url: URL, res: ServerResponse): void {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");

    if (mode === "subscribe" && token === deps.whatsapp.verifyToken && challenge) {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(challenge);
      return;
    }
    res.writeHead(403);
    res.end();
  }

  async function handleEvent(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let rawBody: Buffer;
    try {
      rawBody = await readRawBody(req, MAX_WEBHOOK_BODY_BYTES);
    } catch {
      res.writeHead(413);
      res.end();
      return;
    }

    // Signature check happens before any parsing/processing — an unverified webhook is a direct
    // way to inject fake messages into a customer's conversations
    // (the design doc → "## WhatsApp identity & webhook security").
    if (!verifyWebhookSignature(rawBody, req.headers["x-hub-signature-256"] as string | undefined, deps.whatsapp.appSecret)) {
      res.writeHead(401);
      res.end();
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }

    const inboundMessages = extractInboundMessages(payload);
    for (const message of inboundMessages) {
      // One message's failure (a download error, a turn that throws before its own try/catch
      // catches it, ...) must never prevent the rest of this batch from being processed — each
      // gets its own isolated failure boundary.
      try {
        await processOneMessage(message);
      } catch (caught) {
        deps.events.emit("audit", {
          conversationId: message.from,
          turnId: "whatsapp",
          toolCallId: message.waMessageId,
          decision: "denied",
          detail: `WhatsApp message processing failed: ${caught instanceof Error ? caught.message : String(caught)}`,
        });
      }
    }

    // 200 regardless of per-message outcomes above — a 4xx/5xx here tells Meta the whole
    // *delivery* failed and should be retried, which would just redeliver messages this handler
    // already (at least attempted to) process; per-message failures are reported via the audit
    // event above instead, not by rejecting Meta's delivery.
    res.writeHead(200);
    res.end();
  }

  async function processOneMessage(message: import("../channel/whatsapp-channel.js").WhatsAppInboundMessage): Promise<void> {
    const dedupeKey = `whatsapp:dedupe:${message.waMessageId}`;
    if (await deps.store.get(dedupeKey)) return; // already processed — Meta redelivers at-least-once
    await deps.store.set(dedupeKey, true, DEDUPE_TTL_SECONDS);

    const identity = (await deps.whatsapp.mapIdentity?.(message.from)) ?? { conversationId: message.from, token: message.from };
    const turnId = crypto.randomUUID();

    let attachment: import("@sentix-ai/protocol").AttachmentMetadata | undefined;
    const attachmentFiles = new Map<string, AttachmentInput>();
    if (message.media) {
      const downloaded = await downloadWhatsAppMedia(message.media, deps.whatsapp.accessToken);
      const filename = message.media.filename ?? message.media.id;
      attachment = { id: message.media.id, filename, mimeType: message.media.mimeType, size: downloaded.size };
      attachmentFiles.set(message.media.id, { filename, mimeType: message.media.mimeType, size: downloaded.size, data: downloaded.data });
    }

    const request = await channel.ingest({ message, conversationId: identity.conversationId, token: identity.token, turnId, attachment });

    const emitMessage = (streamMessage: ChatStreamMessage): void => {
      // Fire-and-forget from the turn pipeline's point of view (its `emit` contract only needs
      // this to be awaited when it itself awaits — turn-pipeline.ts's `emitMessage` callback is
      // synchronous-shaped everywhere else too, e.g. mounted-adapter.ts's own `channel.send`
      // call sites) — a failed outbound send is caught and audited, never left unhandled.
      void channel.send(streamMessage, message.from).catch((caught) => {
        deps.events.emit("audit", {
          conversationId: request.conversationId,
          turnId: request.turnId,
          toolCallId: message.waMessageId,
          decision: "denied",
          detail: `WhatsApp send failed for event "${streamMessage.event.type}": ${caught instanceof Error ? caught.message : String(caught)}`,
        });
      });
    };

    await deps.runTurn(request, emitMessage, new AbortController().signal, attachmentFiles.size > 0 ? attachmentFiles : undefined);
  }
}

function readRawBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
