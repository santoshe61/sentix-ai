import crypto from "node:crypto";
import type { ChannelAdapter } from "@sentix-ai/types";
import type { AttachmentMetadata, ChatStreamMessage, ChatTurnRequest, DownloadArtifactBlock, OptionsBlock, UiBlock } from "@sentix-ai/protocol";
import { toolError } from "../errors/chat-error.js";

const GRAPH_API_VERSION = "v20.0";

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
  media?: { id: string; mimeType: string; filename?: string };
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
        if (parsed) messages.push(parsed);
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
      media: { id, mimeType, filename },
    };
  }

  // A tap on a reply button or a list row we sent for an `options` block. Meta delivers it as
  // `type: "interactive"` with either a `button_reply` or a `list_reply`, each carrying the `id`
  // and `title` we sent. The title becomes the message text (what the visitor saw and chose); the
  // id is kept as the selection value, the same pair the web widget sends when an option is tapped.
  if (type === "interactive") {
    const interactive = raw.interactive as Record<string, unknown> | undefined;
    const reply = (interactive?.button_reply ?? interactive?.list_reply) as Record<string, unknown> | undefined;
    const id = reply?.id;
    const title = reply?.title;
    if (typeof id !== "string" || typeof title !== "string") return undefined;
    return { waMessageId, from, timestampSeconds, text: title, selectionValue: id };
  }

  // Every other type (location, contacts, reactions, ...) is a real, documented Meta message type
  // this pass doesn't translate — dropped rather than guessed at, same "don't invent a shape"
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
  ) {}

  /** @param rawPayload - One `WhatsAppInboundMessage` (already split out of the webhook batch by
   *   `extractInboundMessages`), plus the `conversationId`/`token` its identity mapping resolved
   *   to — assembled by `hosting/whatsapp-adapter.ts` before calling this. */
  async ingest(rawPayload: unknown): Promise<ChatTurnRequest> {
    const input = rawPayload as { message: WhatsAppInboundMessage; conversationId: string; token?: unknown; turnId: string; attachment?: AttachmentMetadata };
    return {
      conversationId: input.conversationId,
      turnId: input.turnId,
      message: {
        content: input.message.text ?? "",
        source: "user",
        // Only for a button or list tap, so typed text keeps the plain shape it always had.
        ...(input.message.selectionValue !== undefined ? { selection: { value: input.message.selectionValue } } : {}),
      },
      token: input.token,
      attachments: input.attachment ? [input.attachment] : undefined,
    };
  }

  /**
   * Translates one `ChatStreamMessage` into zero or more Graph API `/messages` calls to `to`.
   * Most event types have no WhatsApp equivalent and are silently no-ops here — `status`,
   * `tool_call`, `tool_result`, and `authentication` are all Web-widget-UI signals with nothing
   * to translate to on a channel with no structured UI surface beyond text/buttons/lists.
   */
  async send(event: ChatStreamMessage, to: string): Promise<void> {
    switch (event.event.type) {
      case "text":
        await this.sendText(to, event.event.content);
        return;
      case "ui":
        await this.sendUiBlock(to, event.event.block);
        return;
      case "error":
        await this.sendText(to, event.event.error.message);
        return;
      case "status":
      case "tool_call":
      case "tool_result":
      case "authentication":
      case "done":
        return;
      default:
        return;
    }
  }

  private async sendText(to: string, body: string): Promise<void> {
    if (!body) return;
    await this.callSendApi({ messaging_product: "whatsapp", to, type: "text", text: { body } });
  }

  /**
   * Downgrades a `ui` block to whatever Meta's interactive-message types can express within
   * their own limits (the design doc → "## Channel adapters": "downgrades `ui` to
   * quick-replies/lists within Meta's limits") — never a 1:1 mapping, since WhatsApp has no
   * generic form/attachment-request surface at all.
   */
  private async sendUiBlock(to: string, block: UiBlock): Promise<void> {
    switch (block.kind) {
      case "options": {
        const b = block as OptionsBlock;
        await this.sendOptions(to, b);
        return;
      }
      case "download_artifact": {
        const b = block as DownloadArtifactBlock;
        await this.sendDocument(to, b);
        return;
      }
      case "text_input":
        // No native structured-input surface — the label itself, sent as plain text, is the
        // best available downgrade; the user's next plain-text reply is what a text_input
        // answer becomes anyway once it reaches the model.
        await this.sendText(to, (block as { label?: string }).label ?? "");
        return;
      case "attachment_request":
        // WhatsApp users can already attach media to any message natively — nothing to prompt
        // for beyond restating what's being asked.
        await this.sendText(to, (block as { label?: string }).label ?? "Please send the file.");
        return;
      default:
        // UnknownUiBlock / any future kind — same "safe fallback, never crash" stance the widget
        // itself takes (the design doc → "## Protocol versioning & compatibility").
        return;
    }
  }

  /** WhatsApp reply buttons cap at 3 options, each label at 20 characters; a list message goes
   *  up to 10 rows with more room per label. Picks whichever fits without truncating anything —
   *  falls back to a plain numbered-text list on the rare case neither native type fits (more
   *  than 10 options), rather than silently dropping choices past the tenth. */
  private async sendOptions(to: string, block: OptionsBlock): Promise<void> {
    const options = block.options;
    const fitsButtons = options.length <= 3 && options.every((o) => o.label.length <= 20);
    if (fitsButtons) {
      await this.callSendApi({
        messaging_product: "whatsapp",
        to,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: block.label },
          action: { buttons: options.map((o) => ({ type: "reply", reply: { id: o.value, title: o.label } })) },
        },
      });
      return;
    }

    if (options.length <= 10) {
      await this.callSendApi({
        messaging_product: "whatsapp",
        to,
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: block.label },
          action: {
            button: "Choose",
            sections: [{ title: block.label.slice(0, 24), rows: options.map((o) => ({ id: o.value, title: o.label.slice(0, 24) })) }],
          },
        },
      });
      return;
    }

    const numbered = options.map((o, i) => `${i + 1}. ${o.label}`).join("\n");
    await this.sendText(to, `${block.label}\n${numbered}`);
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
    });
  }

  private async callSendApi(body: Record<string, unknown>): Promise<void> {
    const response = await this.fetchImpl(`https://graph.facebook.com/${GRAPH_API_VERSION}/${this.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw toolError("whatsapp_send_failed", `WhatsApp send API returned ${response.status}: ${detail}`);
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
