import crypto from "node:crypto";
import type { ChannelAdapter, WhatsAppWords } from "@sentix-ai/types";
import { MAX_LOCATION_TEXT_LENGTH, isLocationAnswer } from "@sentix-ai/protocol";
import type {
  AttachmentMetadata,
  AttachmentRequestBlock,
  ChatStreamMessage,
  ChatTurnRequest,
  DownloadArtifactBlock,
  FormAnswer,
  FormBlock,
  LinkButtonBlock,
  LocationAnswer,
  LocationRequestBlock,
  MediaBlock,
  OptionsBlock,
  TextInputBlock,
  UiBlock,
} from "@sentix-ai/protocol";
import { toolError } from "../errors/chat-error.js";
import {
  BODY_MAX,
  GRAPH_API_VERSION,
  ROW_DESCRIPTION_MAX,
  ROW_TITLE_MAX,
  URL_BUTTON_TEXT_MAX,
  WHATSAPP_WORDS,
  attachmentRequestText,
  locationRequestText,
  numberedOptionsText,
  presentOptions,
  textInputText,
  withHint,
} from "./whatsapp-reply.js";
import { formFallbackText, parseFlowResponse } from "./whatsapp-flow.js";

/** Most characters Meta shows on a Flow's open button; longer is advised against. */
const FLOW_CTA_MAX = 30;

/** Cuts `text` to `max` characters, ending with an ellipsis when it was cut. Used only where
 *  Meta enforces a cap on text that has no better home (a long question label, a description). */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Whether a video address names a file Meta can send as a video message (`.mp4` or `.3gp`, the
 * query string ignored). Anything else (a video service's page) is sent as a link instead.
 *
 * @param url A media block's `https` address.
 * @returns `true` for a path ending in `.mp4`, `.3gp` or `.3gpp`.
 */
export function isVideoFile(url: string): boolean {
  try {
    return /\.(mp4|3gp|3gpp)$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** One already-extracted inbound message — the unit `WhatsAppChannelAdapter.ingest` turns into
 *  a `ChatTurnRequest`. Kept separate from the raw webhook payload because one webhook `POST`
 *  can batch several of these (`extractInboundMessages` below does the batch-splitting; `ingest`
 *  stays a one-message-in, one-`ChatTurnRequest`-out function, matching every other
 *  `ChannelAdapter`). */
export interface WhatsAppInboundMessage {
  waMessageId: string;
  /** E.164 phone number, no leading "+" — exactly how Meta's payload sends it. */
  from: string;
  /** Meta sends this as a Unix-seconds string. */
  timestampSeconds: string;
  /** The words of the message: the typed text, the caption of a media message, or the visible
   *  title of the button or list row the visitor tapped. */
  text?: string;
  /** Set when the visitor tapped a reply button or list row: the `id` we put on that option when
   *  we sent it, which is the option's `value`. Lets a guided flow match the tap exactly instead
   *  of guessing from the title. */
  selectionValue?: string;
  /** A file the visitor sent. `type` is WhatsApp's own message type, which tells a sticker (never
   *  accepted) from an image, and a voice note ("audio") from a document. */
  media?: { id: string; mimeType: string; filename?: string; type: string };
  /** The `wamid` of the message the visitor swipe-replied to, when they did. Only the id arrives
   *  from Meta, never the quoted words, so the handler looks the words up in what it sent. */
  replyToId?: string;
  /** The place the visitor shared (a WhatsApp location message), already checked to be a valid
   *  place. Personal data: it is passed on as `message.location` and never logged. */
  location?: LocationAnswer;
  /** The answers of a submitted WhatsApp Flow (an `nfm_reply`), by field name, already read into
   *  the shape of a `FormAnswer`. Personal data, like `location`. */
  form?: FormAnswer;
}

/**
 * Splits one webhook `POST` body into however many inbound messages it actually carries — Meta
 * batches under `entry[].changes[].value.messages[]`, and a single delivery can legitimately
 * contain more than one (e.g. the customer's phone was offline and several messages queued up).
 * Tolerant of a payload that doesn't match the expected shape at all (a status-update webhook,
 * for instance, has no `messages` field) — returns an empty array rather than throwing, since
 * "nothing to process" is a completely normal outcome here, not an error.
 */
export function extractInboundMessages(rawPayload: unknown): WhatsAppInboundMessage[] {
  const messages: WhatsAppInboundMessage[] = [];
  const entries = asArray((rawPayload as Record<string, unknown> | undefined)?.entry);
  for (const entry of entries) {
    const changes = asArray((entry as Record<string, unknown>)?.changes);
    for (const change of changes) {
      const value = (change as Record<string, unknown>)?.value as Record<string, unknown> | undefined;
      for (const raw of asArray(value?.messages)) {
        const parsed = parseOneMessage(raw as Record<string, unknown>);
        if (!parsed) continue;
        // `context.id` is present when the visitor swipe-replied to an earlier message: it is the
        // `wamid` of the quoted one. Read here once so every message type gets it the same way.
        const contextId = ((raw as Record<string, unknown>).context as Record<string, unknown> | undefined)?.id;
        messages.push(typeof contextId === "string" ? { ...parsed, replyToId: contextId } : parsed);
      }
    }
  }
  return messages;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const MEDIA_TYPES = ["image", "document", "audio", "video", "sticker"] as const;

function parseOneMessage(raw: Record<string, unknown>): WhatsAppInboundMessage | undefined {
  const waMessageId = raw.id;
  const from = raw.from;
  const timestampSeconds = raw.timestamp;
  const type = raw.type;
  if (typeof waMessageId !== "string" || typeof from !== "string" || typeof timestampSeconds !== "string" || typeof type !== "string") {
    return undefined;
  }

  if (type === "text") {
    const body = (raw.text as Record<string, unknown> | undefined)?.body;
    if (typeof body !== "string") return undefined;
    return { waMessageId, from, timestampSeconds, text: body };
  }

  if ((MEDIA_TYPES as readonly string[]).includes(type)) {
    const mediaObj = raw[type] as Record<string, unknown> | undefined;
    const id = mediaObj?.id;
    const mimeType = mediaObj?.mime_type;
    if (typeof id !== "string" || typeof mimeType !== "string") return undefined;
    const filename = typeof mediaObj?.filename === "string" ? (mediaObj.filename as string) : undefined;
    // A caption is what the visitor typed alongside the file ("this is my invoice"). Without it
    // the model would get the file and none of the words that explain it. Only images, videos and
    // documents can carry one; an empty caption is treated as none.
    const caption = typeof mediaObj?.caption === "string" && mediaObj.caption !== "" ? (mediaObj.caption as string) : undefined;
    return {
      waMessageId,
      from,
      timestampSeconds,
      ...(caption !== undefined ? { text: caption } : {}),
      media: { id, mimeType, filename, type },
    };
  }

  // A tap on a reply button or a list row we sent for an `options` block. Meta delivers it as
  // `type: "interactive"` with either a `button_reply` or a `list_reply`, each carrying the `id`
  // and `title` we sent. The title becomes the message text (what the visitor saw and chose); the
  // id is kept as the selection value, the same pair the web widget sends when an option is tapped.
  if (type === "interactive") {
    const interactive = raw.interactive as Record<string, unknown> | undefined;

    // A submitted WhatsApp Flow: `nfm_reply.response_json` holds the answers (a JSON string).
    // Unreadable answers drop the message, like any other payload we cannot make sense of.
    if (interactive?.type === "nfm_reply" || interactive?.nfm_reply !== undefined) {
      const form = parseFlowResponse((interactive?.nfm_reply as Record<string, unknown> | undefined)?.response_json);
      return form ? { waMessageId, from, timestampSeconds, form } : undefined;
    }

    const reply = (interactive?.button_reply ?? interactive?.list_reply) as Record<string, unknown> | undefined;
    const id = reply?.id;
    const title = reply?.title;
    if (typeof id !== "string" || typeof title !== "string") return undefined;
    return { waMessageId, from, timestampSeconds, text: title, selectionValue: id };
  }

  // A location the visitor shared, in answer to our location request or on their own. Meta sends
  // the coordinates as numbers plus an optional venue `name` and `address`. Only a valid place is
  // kept (a broken payload is dropped like any other message we cannot read), and the two text
  // fields are cut to the protocol's cap rather than discarding a long address.
  if (type === "location") {
    const loc = raw.location as Record<string, unknown> | undefined;
    const place: Record<string, unknown> = { latitude: loc?.latitude, longitude: loc?.longitude };
    for (const key of ["name", "address"] as const) {
      const value = loc?.[key];
      if (typeof value === "string" && value !== "") place[key] = value.slice(0, MAX_LOCATION_TEXT_LENGTH);
    }
    if (!isLocationAnswer(place)) return undefined;
    return { waMessageId, from, timestampSeconds, location: place };
  }

  // Every other type (contacts, reactions, ...) is a real, documented Meta message type this pass
  // doesn't translate — dropped rather than guessed at, same "don't invent a shape"
  // stance as web-channel.ts's own minimal structural validation.
  return undefined;
}

/**
 * `X-Hub-Signature-256: sha256=<hex hmac>` — Meta signs the *raw* request body with the app
 * secret before any JSON parsing happens, so this must run against the exact bytes the request
 * arrived with (`hosting/whatsapp-adapter.ts` reads the raw body specifically for this).
 * Timing-safe comparison, not `===` — a webhook signature check is exactly the kind of
 * secret-comparison a timing side-channel could otherwise leak information from.
 */
export function verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined, appSecret: string): boolean {
  if (!signatureHeader) return false;
  const [scheme, providedHex] = signatureHeader.split("=");
  if (scheme !== "sha256" || !providedHex) return false;

  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(providedHex, "hex");
  } catch {
    return false;
  }
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}

/**
 * The `ChannelAdapter` for WhatsApp — a **translation layer**, not a peer implementation of the
 * Web channel (the design doc → "## Channel adapters"). `TTarget` is the recipient's
 * phone number (`from` on the inbound message that started the turn) rather than an HTTP
 * response stream: outbound messages are separate, asynchronous Graph API calls, not a reply
 * written back into the webhook's own response body.
 *
 * Session-window/approved-template rules (Meta only allows freeform replies within a 24h
 * customer-service window; outside it, only pre-approved template messages work) are
 * deliberately **not** mechanically enforced here — per the design doc → "## Channel
 * adapters", that rule is "LLM instructed, Meta approval is customer's job — already decided":
 * template approval is an entirely manual Meta-side process this framework can't automate, so
 * the intended mechanism is the customer's own system prompt/tools being aware of it, not
 * framework-side blocking.
 */
export class WhatsAppChannelAdapter implements ChannelAdapter<string> {
  constructor(
    private readonly accessToken: string,
    private readonly phoneNumberId: string,
    private readonly fetchImpl: typeof fetch = fetch,
    /** Called with the id Meta gave to each message we send and its words, so the handler can
     *  remember what a later swipe-reply quotes. Left out, nothing is remembered. */
    private readonly onSent?: (sent: { id: string; text: string }) => Promise<void>,
  ) {}

  /** @param rawPayload - One `WhatsAppInboundMessage` (already split out of the webhook batch by
   *   `extractInboundMessages`), plus the `conversationId`/`token` its identity mapping resolved
   *   to — assembled by `hosting/whatsapp-adapter.ts` before calling this. */
  async ingest(rawPayload: unknown): Promise<ChatTurnRequest> {
    const input = rawPayload as {
      message: WhatsAppInboundMessage;
      conversationId: string;
      token?: unknown;
      turnId: string;
      attachment?: AttachmentMetadata;
      /** How `interpretReply` read the message against the waiting question. When absent the
       *  message is taken at face value: its text, plus the value of a tapped button or row. */
      reply?: { content: string; selection?: { value: string | string[] }; location?: LocationAnswer; form?: FormAnswer; answer: boolean };
      /** The words of the message the visitor quoted (swipe-reply), looked up by the handler from
       *  what it sent. Becomes `message.replyTo`; the visitor-supplied id alone is never sent on. */
      replyToText?: string;
      /** The sender's language from `WhatsAppConfig.resolveLocale`, already validated. */
      locale?: string;
    };
    const reply = input.reply ?? {
      content: input.message.text ?? "",
      ...(input.message.selectionValue !== undefined ? { selection: { value: input.message.selectionValue } } : {}),
      ...(input.message.location !== undefined ? { location: input.message.location } : {}),
      ...(input.message.form !== undefined ? { form: input.message.form } : {}),
      answer: false,
    };
    return {
      conversationId: input.conversationId,
      turnId: input.turnId,
      message: {
        content: reply.content,
        source: "user",
        // Only for a tap or a mapped reply, so typed text keeps the plain shape it always had.
        ...(reply.selection !== undefined ? { selection: reply.selection } : {}),
        // The shared place, as the structured field a server checks (never put in the text).
        ...(reply.location !== undefined ? { location: reply.location } : {}),
        // The answers of a submitted Flow, as the structured field a server checks.
        ...(reply.form !== undefined ? { form: reply.form } : {}),
        // Tells the server this message answers the question it asked, so its rules are checked.
        ...(reply.answer ? { answer: true } : {}),
        // What the visitor quoted, so the model can tell what "that one" refers to.
        ...(input.replyToText ? { replyTo: { content: input.replyToText } } : {}),
      },
      token: input.token,
      attachments: input.attachment ? [input.attachment] : undefined,
      ...(input.locale !== undefined ? { locale: input.locale } : {}),
      // WhatsApp delivers `media` blocks itself (image, video, or the link as text).
      uiKinds: ["media"],
    };
  }

  /**
   * Translates one `ChatStreamMessage` into zero or more Graph API `/messages` calls to `to`.
   * Most event types have no WhatsApp equivalent and are silently no-ops here — `status`,
   * `tool_call`, `tool_result`, and `signal` are all Web-widget-UI notices with nothing
   * to translate to on a channel with no structured UI surface beyond text/buttons/lists.
   */
  async send(event: ChatStreamMessage, to: string, words: WhatsAppWords = WHATSAPP_WORDS): Promise<void> {
    switch (event.event.type) {
      case "text":
        await this.sendText(to, withHint(event.event.content, event.event.hint));
        return;
      case "ui":
        await this.sendUiBlock(to, event.event.block, words);
        return;
      case "error":
        await this.sendText(to, event.event.error.message);
        return;
      case "status":
      case "tool_call":
      case "tool_result":
      case "signal":
      case "done":
        return;
      default:
        return;
    }
  }

  /**
   * Sends one plain text message outside any turn (a refusal such as "I can't take files right
   * now", or the acknowledgement of "cancel"), where there is no `ChatStreamMessage` to send.
   *
   * @param to - The recipient's phone number.
   * @param body - The message text.
   */
  async sendPlainText(to: string, body: string): Promise<void> {
    await this.sendText(to, body);
  }

  private async sendText(to: string, body: string): Promise<void> {
    if (!body) return;
    await this.callSendApi({ messaging_product: "whatsapp", to, type: "text", text: { body } }, body);
  }

  /**
   * Downgrades a `ui` block to whatever Meta's interactive-message types can express within
   * their own limits (the design doc → "## Channel adapters": "downgrades `ui` to
   * quick-replies/lists within Meta's limits") — never a 1:1 mapping, since WhatsApp has no
   * generic form/attachment-request surface at all.
   */
  private async sendUiBlock(to: string, block: UiBlock, words: WhatsAppWords): Promise<void> {
    switch (block.kind) {
      case "options": {
        const b = block as OptionsBlock;
        await this.sendOptions(to, b, words);
        return;
      }
      case "download_artifact": {
        const b = block as DownloadArtifactBlock;
        await this.sendDocument(to, b);
        return;
      }
      case "text_input":
        // No native input field: the question goes out as a plain message with a hint about the
        // expected format and how to skip or cancel. The visitor's next message is the answer
        // (the handler remembers the question and marks that reply as an answer).
        await this.sendText(to, textInputText(block as TextInputBlock, words));
        return;
      case "attachment_request":
        // WhatsApp has no upload card: say what to send, then the next file message is the answer.
        await this.sendText(to, attachmentRequestText(block as AttachmentRequestBlock, words));
        return;
      case "location_request": {
        // Meta draws its own "Send location" button under the message; the visitor's tap opens
        // their location picker and comes back as an inbound `location` message.
        const body = locationRequestText(block as LocationRequestBlock, words);
        await this.callSendApi({
          messaging_product: "whatsapp",
          to,
          type: "interactive",
          interactive: { type: "location_request_message", body: { text: clip(body, BODY_MAX) }, action: { name: "send_location" } },
        }, body);
        return;
      }
      case "form": {
        // A form built in Meta's own builder can be sent as it is. One that only has `fields` needs
        // a Flow published first, which the handler does (it has the store and the account id), so
        // reaching this point with no `flowId` means no Flow could be made: ask in plain words.
        const b = block as FormBlock;
        if (b.flowId !== undefined) await this.sendFlow(to, { flowId: b.flowId, label: withHint(b.label, b.hint), cta: b.cta });
        else await this.sendText(to, formFallbackText(b, words));
        return;
      }
      case "media":
        await this.sendMedia(to, block as MediaBlock);
        return;
      case "link_button":
        await this.sendLink(to, block as LinkButtonBlock, words);
        return;
      default:
        // UnknownUiBlock / any future kind — same "safe fallback, never crash" stance the widget
        // itself takes (the design doc → "## Protocol versioning & compatibility").
        return;
    }
  }

  /**
   * Sends a published Flow as Meta's interactive `flow` message: the form's label as the body and
   * one button that opens the Flow. When the visitor submits it, the answers come back as an
   * `nfm_reply` message (`parseFlowResponse`).
   *
   * @param to - The recipient's phone number.
   * @param flow.flowId - Id of the published Flow.
   * @param flow.label - The message body (what the form is for).
   * @param flow.cta - The button text; defaults to "Fill in the form" and is cut to about 30 characters.
   * @param flow.screen - Entry screen. Only given for a Flow this server generated (its first screen
   *   is known); left out for a Flow built in Meta's builder, which opens at its own first screen.
   */
  async sendFlow(to: string, flow: { flowId: string; label: string; cta?: string; screen?: string }, words: WhatsAppWords = WHATSAPP_WORDS): Promise<void> {
    await this.callSendApi({
      messaging_product: "whatsapp",
      to,
      type: "interactive",
      interactive: {
        type: "flow",
        body: { text: clip(flow.label, BODY_MAX) },
        action: {
          name: "flow",
          parameters: {
            flow_message_version: "3",
            // Meta wants some identifier from us; nothing here reads it back (the sender's number
            // already says whose answers these are), so a random one is enough.
            flow_token: crypto.randomUUID(),
            flow_id: flow.flowId,
            flow_cta: clip(flow.cta ?? words.flowButton, FLOW_CTA_MAX),
            mode: "published",
            flow_action: "navigate",
            ...(flow.screen !== undefined ? { flow_action_payload: { screen: flow.screen } } : {}),
          },
        },
      },
    }, flow.label);
  }

  /**
   * Sends an options question the way `presentOptions` decides: reply buttons (up to 3 short
   * labels), a list (up to 10 rows, each with its description), or numbered text (a longer list,
   * a long label, or a multiple-choice question, which WhatsApp has no control for). Nothing is
   * cut off silently: when a label does not fit a native control the question goes out as text.
   * The reply to the numbered text is read back by `interpretReply`.
   */
  private async sendOptions(to: string, block: OptionsBlock, words: WhatsAppWords): Promise<void> {
    const presentation = presentOptions(block);
    const body = { text: clip(withHint(block.label, block.hint), BODY_MAX) };

    if (presentation === "buttons") {
      await this.callSendApi({
        messaging_product: "whatsapp",
        to,
        type: "interactive",
        interactive: {
          type: "button",
          body,
          action: { buttons: block.options.map((o) => ({ type: "reply", reply: { id: o.value, title: o.label } })) },
        },
      }, block.label);
      return;
    }

    if (presentation === "list") {
      await this.callSendApi({
        messaging_product: "whatsapp",
        to,
        type: "interactive",
        interactive: {
          type: "list",
          body,
          action: {
            button: clip(words.listButton, ROW_TITLE_MAX),
            sections: [
              {
                title: clip(block.label, ROW_TITLE_MAX),
                rows: block.options.map((o) => ({
                  id: o.value,
                  title: o.label,
                  // Optional second line; Meta caps it, so a long description is clipped, not dropped.
                  ...(o.description ? { description: clip(o.description, ROW_DESCRIPTION_MAX) } : {}),
                })),
              },
            ],
          },
        },
      }, block.label);
      return;
    }

    await this.sendText(to, numberedOptionsText(block, words));
  }

  /**
   * Sends a `media` block: a picture as an image message, a video file as a video message, any
   * other video address (a page of a video service) as a text message with the link, which
   * WhatsApp previews itself. The caption rides along (cut to the body limit).
   *
   * Meta fetches the file from the address itself; this server never does. If Meta refuses the
   * message (an unreachable address, a type or size it does not take) the visitor still gets the
   * words and the link as a text message, so a bad file never costs them the content. A block's
   * own `fallback` text, when it has one, is what that text message says.
   *
   * @param to - The recipient's phone number.
   * @param block - The media block.
   */
  private async sendMedia(to: string, block: MediaBlock): Promise<void> {
    const caption = block.caption ? clip(block.caption, BODY_MAX) : undefined;
    const asText = (): string => block.fallback ?? [block.caption, block.url].filter((part) => part).join("\n");
    // A video address that is not a file Meta can take (a service's page) goes out as a link.
    if (block.type === "video" && !isVideoFile(block.url)) {
      await this.sendText(to, asText());
      return;
    }
    const kind = block.type === "image" ? "image" : "video";
    try {
      await this.callSendApi(
        { messaging_product: "whatsapp", to, type: kind, [kind]: { link: block.url, ...(caption ? { caption } : {}) } },
        caption ?? block.url,
      );
    } catch {
      await this.sendText(to, asText());
    }
  }

  /**
   * Sends a `link_button` as Meta's URL button (one tappable button that opens the link). Meta
   * accepts only https links, and a button text is short, so a longer label becomes the message
   * body with a generic "Open link" button. Anything that is not an https URL goes out as plain
   * "label: url" text instead, which is better than silently dropping the link.
   */
  private async sendLink(to: string, block: LinkButtonBlock, words: WhatsAppWords): Promise<void> {
    if (!/^https:\/\//i.test(block.url)) {
      await this.sendText(to, `${block.label}${words.linkFallbackJoin}${block.url}`);
      return;
    }
    await this.callSendApi({
      messaging_product: "whatsapp",
      to,
      type: "interactive",
      interactive: {
        type: "cta_url",
        body: { text: clip(block.label, BODY_MAX) },
        action: {
          name: "cta_url",
          parameters: { display_text: block.label.length <= URL_BUTTON_TEXT_MAX ? block.label : "Open link", url: block.url },
        },
      },
    }, block.label);
  }

  /** Meta's `document`/`image` message types accept a public `link` directly — no separate
   *  upload step needed, unlike sending a *locally-held* file. `download_artifact.url` is
   *  already a customer-hosted URL by the time it reaches here (`ExecutionGateway.extractUiBlock`
   *  already validated its shape — see that method's own doc comment on what "validated" does
   *  and doesn't mean about the URL's safety). */
  private async sendDocument(to: string, block: DownloadArtifactBlock): Promise<void> {
    const isImage = block.mimeType.startsWith("image/");
    await this.callSendApi({
      messaging_product: "whatsapp",
      to,
      type: isImage ? "image" : "document",
      [isImage ? "image" : "document"]: isImage ? { link: block.url } : { link: block.url, filename: block.filename },
    }, block.filename);
  }

  /**
   * Shows WhatsApp's "typing…" bubble to the visitor while a reply is being prepared. Meta has no
   * separate call for it: it rides on the "mark as read" request for the visitor's message, which
   * also ticks that message (and any earlier ones) blue. The bubble goes away by itself when our
   * next message is sent, or after about 25 seconds, whichever comes first.
   *
   * Best effort: this is a courtesy, so a failure (a bad token shows up on the real send anyway,
   * an expired or unknown message id is error 131009) is swallowed and never blocks the turn.
   *
   * @param waMessageId - The `wamid` of the visitor's message, exactly as Meta delivered it.
   */
  async showTyping(waMessageId: string): Promise<void> {
    try {
      await this.postToMessages({
        messaging_product: "whatsapp",
        status: "read",
        message_id: waMessageId,
        typing_indicator: { type: "text" },
      });
    } catch {
      // Intentionally ignored — see the doc comment.
    }
  }

  /**
   * Sends one message and, when `onSent` is set, reports the id Meta gave it together with the
   * words of it. The visitor can later quote the message (swipe-reply), and that quote carries
   * only this id, so the words must be kept on our side to know what was quoted.
   *
   * @param body - The Graph API `/messages` payload.
   * @param words - The human-readable text of the message, kept for reply context.
   */
  private async callSendApi(body: Record<string, unknown>, words?: string): Promise<void> {
    const sentId = await this.postToMessages(body);
    if (this.onSent && sentId !== undefined && words) {
      try {
        await this.onSent({ id: sentId, text: words });
      } catch {
        // Remembering is best effort: the message is already delivered, and a reply that quotes it
        // simply arrives without the quoted words.
      }
    }
  }

  /**
   * One POST to the Graph API `/messages` endpoint, shared by real messages and the typing call.
   *
   * @param body - The JSON payload.
   * @returns The id Meta assigned to a sent message (`messages[0].id`), or `undefined` when the
   *   response carries none (a typing call answers `{ success: true }`, and a fake in a test may
   *   answer anything).
   * @throws A `whatsapp_send_failed` tool error when Meta answers with a non-2xx status.
   */
  private async postToMessages(body: Record<string, unknown>): Promise<string | undefined> {
    const response = await this.fetchImpl(`https://graph.facebook.com/${GRAPH_API_VERSION}/${this.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw toolError("whatsapp_send_failed", `WhatsApp send API returned ${response.status}: ${detail}`);
    }
    // Read defensively: the id is only a convenience for reply context, so an unexpected body
    // shape means "no id", never an error.
    try {
      const parsed = (await response.json()) as { messages?: Array<{ id?: unknown }> };
      const id = parsed.messages?.[0]?.id;
      return typeof id === "string" ? id : undefined;
    } catch {
      return undefined;
    }
  }
}

/**
 * Downloads one inbound media attachment's real bytes — a two-step Graph API dance (get a
 * short-lived URL by media id, then GET that URL with the same bearer token) unrelated to the
 * `/messages` send endpoint above. Reuses the exact same channel-agnostic
 * `attachmentFiles`/`AttachmentMetadata` contract `apps/api/src/hosting/mounted-adapter.ts`
 * built for the Web channel's multipart uploads — `runTurnPipeline`, the auto-registered
 * `processAttachment` tool, and the system prompt's attachment listing all work unmodified for a
 * WhatsApp-originated attachment, no channel-specific plumbing needed past this one function.
 */
export async function downloadWhatsAppMedia(
  media: { id: string; mimeType: string; filename?: string },
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ data: Uint8Array; size: number }> {
  const metaResponse = await fetchImpl(`https://graph.facebook.com/${GRAPH_API_VERSION}/${media.id}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!metaResponse.ok) {
    throw toolError("whatsapp_media_lookup_failed", `Could not resolve WhatsApp media ${media.id}: ${metaResponse.status}`);
  }
  const { url } = (await metaResponse.json()) as { url?: string };
  if (!url) throw toolError("whatsapp_media_lookup_failed", `WhatsApp media ${media.id} lookup returned no url`);

  const fileResponse = await fetchImpl(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!fileResponse.ok) {
    throw toolError("whatsapp_media_download_failed", `Could not download WhatsApp media ${media.id}: ${fileResponse.status}`);
  }
  const data = new Uint8Array(await fileResponse.arrayBuffer());
  return { data, size: data.byteLength };
}
