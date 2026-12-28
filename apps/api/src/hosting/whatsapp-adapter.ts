import crypto from "node:crypto";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { isLocaleTag, isUiBlock, type ChatStreamMessage, type ChatTurnRequest, type FormBlock, type MediaBlock, type UiBlock } from "@sentix-ai/protocol";
import type { AttachmentInput, Store, WhatsAppConfig, WhatsAppWords } from "@sentix-ai/types";
import { WhatsAppChannelAdapter, downloadWhatsAppMedia, extractInboundMessages, verifyWebhookSignature } from "../channel/whatsapp-channel.js";
import { interpretReply, isQuestion, resolveWhatsAppWords, type QuestionBlock } from "../channel/whatsapp-reply.js";
import { FLOW_SCREEN_ID, buildFlowJson, flowHash, formFallbackText, publishFlow } from "../channel/whatsapp-flow.js";
import { ServerEventBus } from "../server-event-bus.js";
import { forgetQuestion } from "../turn/pending-question.js";
import { MAX_REPLY_CONTEXT_CHARS } from "../turn/reply-context.js";

/** How long the question we last sent is remembered. Same as the server's own record of it. */
const ASKED_QUESTION_TTL_SECONDS = 24 * 60 * 60;

/** `Store` key of the question last sent to a WhatsApp conversation. Separate from the LLM
 *  server's own `pendingQuestion:` record: that one is what the server CHECKS an answer against,
 *  this one is what the adapter needs to READ a reply (map "2" to an option, see "skip"), and it
 *  exists for guided conversations too, which have no server-side record. */
function askedQuestionKey(conversationId: string): string {
  return `whatsappQuestion:${conversationId}`;
}

/** Remembers a question we just sent, replacing any earlier one. */
async function rememberAskedQuestion(store: Store, conversationId: string, block: QuestionBlock): Promise<void> {
  await store.set(askedQuestionKey(conversationId), block, ASKED_QUESTION_TTL_SECONDS);
}

/** Forgets the remembered question (the visitor's next message consumed it). */
async function forgetRememberedQuestion(store: Store, conversationId: string): Promise<void> {
  await store.delete(askedQuestionKey(conversationId));
}

/** The question still waiting for an answer, if any. A stored value that is not a valid question
 *  block (corrupted or hand-edited) counts as none. */
async function recallQuestion(store: Store, conversationId: string): Promise<QuestionBlock | undefined> {
  const stored: unknown = await store.get(askedQuestionKey(conversationId));
  return isUiBlock(stored) && isQuestion(stored as UiBlock) ? (stored as QuestionBlock) : undefined;
}

/** How long the words of a message we sent are kept for reply context. A visitor can swipe-reply
 *  to a message from days ago; a week covers nearly all of it without keeping text forever. */
const SENT_TEXT_TTL_SECONDS = 7 * 24 * 60 * 60;

/** `Store` key of the words of one message we sent, by the id Meta gave it. */
function sentTextKey(waMessageId: string): string {
  return `whatsappSent:${waMessageId}`;
}

/** How long the id of a Flow we published is remembered, by a hash of its JSON. A published Flow
 *  lives in Meta's account for ever; forgetting it only means the next send publishes a duplicate,
 *  so a long expiry keeps duplicates rare without keeping the entry for ever. */
const FLOW_ID_TTL_SECONDS = 90 * 24 * 60 * 60;

/** `Store` key of the id of the Flow published for one Flow JSON (by its hash). */
function flowIdKey(hash: string): string {
  return `whatsappFlow:${hash}`;
}

/** How long after a message arrives the typing bubble is shown again. Meta hides it after about
 *  25 seconds, and a slow turn (model plus tools) can take longer, so it is refreshed once. */
const TYPING_REFRESH_MS = 20_000;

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
  /**
   * What "cancel" means to the server behind this handler. Left out (the LLM server), "cancel"
   * only drops the waiting question and the adapter says so. Set (the guided server passes
   * `"menu"`), the visitor's "cancel" is run as a normal message with these words, because a
   * guided conversation keeps its own place and has to be told to leave it.
   */
  cancelText?: string;
  /** The `fetch` used for every Graph API call. Defaults to the global one; tests pass a fake. */
  fetchImpl?: typeof fetch;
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
  // Every message we send is remembered by the id Meta gives it, so that a swipe-reply to it can
  // be turned back into the words that were quoted (Meta's webhook carries only the id).
  const channel = new WhatsAppChannelAdapter(deps.whatsapp.accessToken, deps.whatsapp.phoneNumberId, deps.fetchImpl, async (sent) => {
    await deps.store.set(sentTextKey(sent.id), sent.text.slice(0, MAX_REPLY_CONTEXT_CHARS), SENT_TEXT_TTL_SECONDS);
  });

  // Flows being published right now, by hash: two visitors asking for the same form at the same
  // moment share one publish instead of creating two identical Flows in the customer's account.
  const flowsInFlight = new Map<string, Promise<string>>();

  /**
   * The id of the published Flow for a form's fields: found in the store when this exact form was
   * published before, otherwise published now and remembered.
   *
   * @returns The Flow id and its entry screen.
   * @throws When the form cannot be a Flow, `businessAccountId` is not set, or Meta refuses.
   */
  async function flowForForm(block: FormBlock, words: WhatsAppWords): Promise<{ flowId: string; screen: string }> {
    const built = buildFlowJson(block, words);
    if (!built.ok) throw new Error(`The form cannot be shown as a WhatsApp Flow: ${built.reason}`);
    const businessAccountId = deps.whatsapp.businessAccountId;
    if (!businessAccountId) throw new Error("whatsapp.businessAccountId is not set, so the form cannot be published as a WhatsApp Flow");

    const hash = flowHash(built.json);
    const known = await deps.store.get(flowIdKey(hash));
    if (typeof known === "string") return { flowId: known, screen: built.screen };

    let publishing = flowsInFlight.get(hash);
    if (!publishing) {
      publishing = publishFlow({
        accessToken: deps.whatsapp.accessToken,
        businessAccountId,
        name: `Sentix form ${hash.slice(0, 8)}`,
        json: built.json,
        fetchImpl: deps.fetchImpl ?? fetch,
      })
        .then(async (flowId) => {
          await deps.store.set(flowIdKey(hash), flowId, FLOW_ID_TTL_SECONDS);
          return flowId;
        })
        .finally(() => flowsInFlight.delete(hash));
      flowsInFlight.set(hash, publishing);
    }
    return { flowId: await publishing, screen: built.screen };
  }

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
    // The sender's language and the channel's own words for it, resolved once per message.
    const locale = await resolveLocaleSafely(message.from);
    const words = await resolveWordsSafely({ locale, waPhoneNumber: message.from, conversationId: identity.conversationId, token: identity.token });

    // Read the message against the question we last asked this visitor (if any): a tap or a typed
    // reply to it is an answer, "skip"/"cancel" are ways out, and a file nobody asked for is
    // refused before it is even downloaded.
    let pending = await recallQuestion(deps.store, identity.conversationId);

    // The words of the message the visitor swipe-replied to, from our own copy of what we sent.
    // Unknown (expired, or not a message of ours) means no context, never a guess.
    const quotedText =
      message.replyToId !== undefined ? ((await deps.store.get(sentTextKey(message.replyToId))) as string | undefined) : undefined;
    // A typed reply that quotes an OLDER message is not an answer to the waiting question, even
    // though that question is still the last one asked. Every question we send contains its own
    // label (as the body, or in the hint text), so a quote without it is a quote of something else.
    // A tap is the exception: it is always an answer to what it was tapped on.
    if (pending !== undefined && typeof quotedText === "string" && message.selectionValue === undefined && !quotedText.includes(pending.label.slice(0, MAX_REPLY_CONTEXT_CHARS))) {
      pending = undefined;
    }

    const interpreted = interpretReply(
      {
        text: message.text,
        selectionValue: message.selectionValue,
        media: message.media ? { mimeType: message.media.mimeType, type: message.media.type } : undefined,
        location: message.location,
        form: message.form,
      },
      pending,
      words,
    );

    if (interpreted.kind === "refuse") {
      // The question (if any) stays pending: the visitor can still answer it properly.
      await channel.sendPlainText(message.from, interpreted.message);
      return;
    }

    // From here the waiting question is consumed. If the server refuses the answer it sends the
    // same card again, which is remembered again below; if it accepts, nothing is left waiting.
    await forgetRememberedQuestion(deps.store, identity.conversationId);

    if (interpreted.kind === "cancel") {
      await forgetQuestion(deps.store, identity.conversationId);
      // A guided conversation keeps its own place, so it is told to go to its menu; the LLM
      // server has nothing else to unwind and just acknowledges.
      if (deps.cancelText === undefined) {
        await channel.sendPlainText(message.from, words.cancelled);
        return;
      }
    }
    // A cancel that reaches here (guided) runs as a normal message with the configured words.
    const reply = interpreted.kind === "turn" ? interpreted : { content: deps.cancelText ?? "", answer: false };

    // Show "typing…" now that a reply is certain, before the slow work (a media download, the model,
    // tools). Awaited, so it always lands BEFORE our first message: a call that arrived after a
    // fast reply (a guided turn answers instantly) would leave the bubble up for no reason. It is
    // best effort and never throws. Shown again once for a long turn; the timer never outlives it.
    await channel.showTyping(message.waMessageId);
    const typingRefresh = setTimeout(() => void channel.showTyping(message.waMessageId), TYPING_REFRESH_MS);
    typingRefresh.unref();
    try {
      await runOneTurn(message, identity, turnId, reply, quotedText, locale, words);
    } finally {
      clearTimeout(typingRefresh);
    }
  }

  /**
   * Downloads any file, builds the turn request and runs the turn, delivering every message it
   * produces in order. Split out of `processOneMessage` so the typing refresh timer can be cleared
   * in one `finally` however the turn ends.
   */
  /**
   * The sender's language from `WhatsAppConfig.resolveLocale`, if the host configured one. Never
   * throws: a failing lookup or an invalid tag means "no locale" for this message, nothing more.
   */
  async function resolveLocaleSafely(waPhoneNumber: string): Promise<string | undefined> {
    if (!deps.whatsapp.resolveLocale) return undefined;
    try {
      const locale = await deps.whatsapp.resolveLocale(waPhoneNumber);
      return isLocaleTag(locale) ? locale : undefined;
    } catch (caught) {
      console.error("[chatbot] whatsapp.resolveLocale failed; the turn has no locale:", caught instanceof Error ? caught.message : caught);
      return undefined;
    }
  }

  /**
   * The channel's own words for one inbound message: English, with whatever `WhatsAppConfig.words`
   * returned laid over it. Never throws: a failing resolver or an unusable result means English
   * for this message, logged once.
   */
  async function resolveWordsSafely(context: { locale?: string; waPhoneNumber: string; conversationId: string; token?: unknown }): Promise<WhatsAppWords> {
    if (!deps.whatsapp.words) return resolveWhatsAppWords();
    try {
      return resolveWhatsAppWords(await deps.whatsapp.words(context));
    } catch (caught) {
      console.error("[chatbot] whatsapp.words failed; using the English words for this message:", caught instanceof Error ? caught.message : caught);
      return resolveWhatsAppWords();
    }
  }

  /**
   * Gives the host's `WhatsAppConfig.renderMedia` hook the first chance to send a `media` block.
   * Never throws: a hook that throws is logged and counts as "not handled", so the built-in
   * delivery still runs and the visitor still gets the picture or the link.
   *
   * @returns `true` when the hook sent the block itself.
   */
  async function mediaSentByHost(block: MediaBlock, waPhoneNumber: string, conversationId: string): Promise<boolean> {
    if (!deps.whatsapp.renderMedia) return false;
    try {
      return (await deps.whatsapp.renderMedia(block, { waPhoneNumber, conversationId })) === true;
    } catch (caught) {
      console.error("[chatbot] whatsapp.renderMedia failed; using the built-in delivery:", caught instanceof Error ? caught.message : caught);
      return false;
    }
  }

  async function runOneTurn(
    message: import("../channel/whatsapp-channel.js").WhatsAppInboundMessage,
    identity: { conversationId: string; token?: unknown },
    turnId: string,
    reply: {
      content: string;
      selection?: { value: string | string[] };
      location?: import("@sentix-ai/protocol").LocationAnswer;
      form?: import("@sentix-ai/protocol").FormAnswer;
      answer: boolean;
    },
    quotedText: string | undefined,
    locale: string | undefined,
    words: WhatsAppWords,
  ): Promise<void> {
    let attachment: import("@sentix-ai/protocol").AttachmentMetadata | undefined;
    const attachmentFiles = new Map<string, AttachmentInput>();
    if (message.media) {
      const downloaded = await downloadWhatsAppMedia(message.media, deps.whatsapp.accessToken, deps.fetchImpl);
      const filename = message.media.filename ?? message.media.id;
      attachment = { id: message.media.id, filename, mimeType: message.media.mimeType, size: downloaded.size };
      attachmentFiles.set(message.media.id, { filename, mimeType: message.media.mimeType, size: downloaded.size, data: downloaded.data });
    }

    const request = await channel.ingest({
      message,
      conversationId: identity.conversationId,
      token: identity.token,
      locale,
      turnId,
      attachment,
      reply,
      replyToText: quotedText,
    });

    // Sends are chained so messages reach the visitor in the order the turn produced them. The
    // turn's `emitMessage` callback is synchronous, so without a chain two quick events (a text,
    // then the buttons under it) could race and arrive swapped. A failed send is audited and the
    // chain carries on; it is never left as an unhandled rejection.
    let outbox: Promise<void> = Promise.resolve();
    const emitMessage = (streamMessage: ChatStreamMessage): void => {
      outbox = outbox.then(async () => {
        try {
          if (streamMessage.event.type === "ui" && streamMessage.event.block.kind === "form") {
            await sendForm(streamMessage.event.block as FormBlock, message.from, request, words);
          } else if (streamMessage.event.type === "ui" && streamMessage.event.block.kind === "media" && (await mediaSentByHost(streamMessage.event.block as MediaBlock, message.from, identity.conversationId))) {
            // The host's own `renderMedia` hook sent it; nothing more to do.
          } else {
            await channel.send(streamMessage, message.from, words);
          }
          // A question we just sent is what the visitor's next message answers.
          const event = streamMessage.event;
          if (event.type === "ui" && isQuestion(event.block)) {
            await rememberAskedQuestion(deps.store, identity.conversationId, event.block);
          }
        } catch (caught) {
          deps.events.emit("audit", {
            conversationId: request.conversationId,
            turnId: request.turnId,
            toolCallId: message.waMessageId,
            decision: "denied",
            detail: `WhatsApp send failed for event "${streamMessage.event.type}": ${caught instanceof Error ? caught.message : String(caught)}`,
          });
        }
      });
    };

    await deps.runTurn(request, emitMessage, new AbortController().signal, attachmentFiles.size > 0 ? attachmentFiles : undefined);
    // Everything the turn said is delivered before Meta's webhook call is answered.
    await outbox;
  }

  /**
   * Shows a `form` block on WhatsApp. A form with a `flowId` is sent as that Flow. A form with only
   * `fields` is published as a Flow first (once, then reused). When that is not possible (no
   * `businessAccountId`, a form Flows cannot express, Meta refusing it) the form goes out as a plain
   * list of questions instead and the reason is audited, so the visitor is never left without the
   * question and the developer can see why it is not a Flow.
   *
   * @param block - The form.
   * @param to - The visitor's phone number.
   * @param request - The turn the form belongs to, for the audit record.
   */
  async function sendForm(block: FormBlock, to: string, request: ChatTurnRequest, words: WhatsAppWords): Promise<void> {
    if (block.flowId !== undefined) {
      await channel.sendFlow(to, { flowId: block.flowId, label: block.label, cta: block.cta }, words);
      return;
    }
    try {
      const { flowId, screen } = await flowForForm(block, words);
      await channel.sendFlow(to, { flowId, label: block.label, cta: block.cta, screen }, words);
    } catch (caught) {
      deps.events.emit("audit", {
        conversationId: request.conversationId,
        turnId: request.turnId,
        toolCallId: "whatsapp-flow",
        decision: "denied",
        detail: `A form was sent as plain text instead of a WhatsApp Flow: ${caught instanceof Error ? caught.message : String(caught)}`,
      });
      await channel.sendPlainText(to, formFallbackText(block, words));
    }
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
