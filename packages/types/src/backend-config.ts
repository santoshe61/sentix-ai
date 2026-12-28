import type { AttachmentAccept, MediaBlock } from "@sentix-ai/protocol";
import type { z } from "zod";
import type { LanguageModel } from "ai";
import type { ToolDefinition } from "./tool.js";
import type { VerifyAuth } from "./auth.js";
import type { SuggestTools } from "./tool-suggestion.js";
import type { Store, TieredStoreOptions } from "./store.js";
import type { StorageAdaptor } from "./storage-adaptor.js";
import type { ProcessAttachmentHandler } from "./attachments.js";
import type { GatewayConfig } from "./gateway.js";
import type { GuardrailsConfig } from "./guardrails.js";
import type { SecurityConfig } from "./security.js";
import type { ServerEventMap } from "./server-events.js";
import type { TurnResolutionContext } from "./turn-resolution-context.js";

export interface AiConfig<TAuthUser = unknown> {
  /**
   * A pre-constructed Vercel AI SDK `LanguageModel` — the customer imports whichever provider
   * package they need (`@ai-sdk/openai`, `@ai-sdk/anthropic`, ...) and builds this themselves,
   * e.g. `model: openai("gpt-4o")`. Deliberately not a `{ provider: string, model: string }`
   * pair: there's no sound way for this framework to turn a provider *name* into a real
   * provider without either dynamically importing every possible `@ai-sdk/*` package (fragile,
   * against `CLAUDE.md`'s "almost no external dependencies") or bundling all of them (dependency
   * bloat for providers a given deployment never uses). Taking the already-constructed model
   * keeps `apps/api` provider-agnostic with zero provider packages of its own — matches
   * the design doc's own framing: "model/provider interface — inherited from Vercel AI
   * SDK, we only need a config surface for selecting/configuring it."
   *
   * Also accepts a function, resolved once per turn immediately after `verifyAuth` (see
   * `TurnResolutionContext`'s own doc comment) — for a customer deployment that is itself
   * multi-tenant and needs a different model/provider/credentials per sub-customer, without
   * running a separate `createChatbotServer()` instance per tenant. The static form remains the
   * common case; reach for the function form only when the model genuinely varies by who's
   * calling.
   */
  model: LanguageModel | ((context: TurnResolutionContext<TAuthUser>) => LanguageModel | Promise<LanguageModel>);
  temperature?: number;
}

/**
 * Every word and phrase the WhatsApp channel writes itself (the controls and instructions around a
 * question, as opposed to your flow's own text). English by default; `WhatsAppConfig.words` returns
 * overrides per inbound message so they can follow the user's language. Entries that take
 * arguments are functions, because word order differs between languages.
 *
 * The three reply words (`skipWord`, `acceptWord`, `cancelWord`) are also what a visitor may type.
 * A reply is read against the translated word AND the English default, so a user who types
 * English is never trapped.
 *
 * Meta limits what fits: a reply-button title is 20 characters, a list row title 24, its
 * description 72, a URL button 20. Longer text is cut by the channel; translated words are
 * often longer than English, so keep `listButton` short (24 characters at most).
 */
export interface WhatsAppWords {
  /** What to type to skip an optional question. */
  skipWord: string;
  /** What to type to accept the suggested (pre-filled) answer. */
  acceptWord: string;
  /** What to type to stop answering a question. */
  cancelWord: string;
  /** Sent after the user cancels a question. */
  cancelled: string;
  /** Sent when a file arrives while no file was asked for. */
  noFilesNow: string;
  /** Sent when a sticker arrives. */
  noStickers: string;
  /** The button that opens a list of choices. */
  listButton: string;
  /** Between a link's label and its URL when a link cannot be a button: `Label: https://...`. */
  linkFallbackJoin: string;
  /** Under a numbered list of single choices. */
  replyWithNumber: string;
  /** Under a numbered list of several choices. */
  replyWithNumbers: string;
  /** Added under an optional question's choices: ` Or reply skip.` */
  orReplySkip: (skip: string) => string;
  /** Tells the user a suggested answer exists: `Suggested: 560001. Reply ok to use it.` */
  suggested: (shown: string, accept: string) => string;
  /** The first words of a file request: `Send a photo`. `what` comes from `describeAccept`. */
  sendFile: (what: string) => string;
  /** The size limit of a file request: `up to 5 MB`. */
  upToMB: (mb: number | string) => string;
  /** Said for a file request that takes several files. */
  onePerMessage: string;
  /** Refusal for a file of a type that is not accepted: `That file type isn't accepted. Please send a PDF.` */
  fileTypeRefused: (what: string) => string;
  /** How to get out of a required question: `Reply cancel to stop.` */
  exitRequired: (cancel: string) => string;
  /** How to get out of an optional question. */
  exitOptional: (skip: string, cancel: string) => string;
  /** The expected kind of a typed answer, by input type. */
  inputKind: { email: string; tel: string; number: string; url: string; date: string };
  /** `Please send an email address (at least 3).` `kind` is an `inputKind` entry, `range` the bounds text or `""`. */
  pleaseSend: (kind: string, range: string) => string;
  /** A length or value rule with no input kind: `Length or value: at least 3.` */
  lengthOrValue: (range: string) => string;
  /** A bound in a range text. */
  atLeast: (n: number | string) => string;
  /** A bound in a range text. */
  atMost: (n: number | string) => string;
  /** The words a visitor sees for an accepted file kind. Defaults to the protocol's English `describeAccept`. */
  describeAccept?: (accept: AttachmentAccept) => string;
  /** The button that opens a form (Meta's Flow button, 30 characters at most). */
  flowButton: string;
  /** The submit button inside a form Flow. */
  flowSubmit: string;
  /** Asked at the end of a form sent as plain questions. */
  answerInOneMessage: string;
}

/** What a `WhatsAppConfig.words` resolver is told: who the inbound message is from and which language. */
export interface WhatsAppWordsContext {
  /** The language from `WhatsAppConfig.resolveLocale`, if any. */
  locale?: string;
  /** The sender's number (E.164, no leading "+"). */
  waPhoneNumber: string;
  /** The conversation this message belongs to (after `mapIdentity`). */
  conversationId: string;
  /** The token `mapIdentity` returned, if any. (The verified user is resolved later, inside the turn.) */
  token?: unknown;
}

export interface WhatsAppConfig {
  /** Meta app secret — HMAC key for verifying `X-Hub-Signature-256` on inbound webhook POSTs.
   *  Not optional in practice: an unverified webhook endpoint is a direct way to inject fake
   *  messages into a customer's conversations (the design doc → "## WhatsApp identity &
   *  webhook security"). */
  appSecret: string;
  /** Bearer token for the WhatsApp Cloud API's `/messages` endpoint — used to send every
   *  outbound message (`apps/api/src/channel/whatsapp-channel.ts`'s `send`). */
  accessToken: string;
  /** The Cloud API phone number id outbound messages are sent *from* — part of the Graph API
   *  URL (`/{phoneNumberId}/messages`), not the customer-facing WhatsApp number itself. */
  phoneNumberId: string;
  /**
   * The WhatsApp Business Account id (not the phone number id). Needed only to show a `form` block
   * that has `fields` as a native WhatsApp Flow: the server creates and publishes the Flow in this
   * account through Meta's Flows API. Without it such a form is sent as a plain list of questions;
   * a form with a `flowId` (built in Meta's Flow builder) works without it.
   */
  businessAccountId?: string;
  /**
   * Meta's webhook subscription handshake (a one-time `GET` with `hub.mode=subscribe` +
   * `hub.verify_token` + `hub.challenge`) checks this value against whatever the customer typed
   * into the Meta App Dashboard's "Verify Token" field when subscribing the webhook — an
   * arbitrary string the customer picks, not something Meta issues.
   */
  verifyToken: string;
  /**
   * Maps an inbound message's sender phone number (E.164, no leading "+", exactly how Meta's
   * webhook payload sends it) to this conversation's `conversationId` and — where the
   * customer's use case needs one — an auth token to forward into `ChatTurnRequest.token`/
   * `verifyAuth`. This is the adapter's own identity-resolution path per
   * the design doc → "## WhatsApp identity & webhook security": "a WhatsApp phone
   * number isn't a `setAuth` token... phone number → an equivalent authentication lookup where
   * the customer's use case needs one (their own customer database keyed by phone number, most
   * likely)." Optional — unset means the framework's own default: use the phone number
   * directly as both `conversationId` and `token`, which is enough for a deployment with no
   * customer-database lookup of its own.
   */
  mapIdentity?: (
    waPhoneNumber: string,
  ) => { conversationId: string; token?: unknown } | Promise<{ conversationId: string; token?: unknown }>;
  /**
   * The language to use for an inbound message's sender (E.164, no leading "+"), as a short
   * BCP-47-style tag such as `"hi"` or `"en-IN"`. WhatsApp itself sends no locale, so without this
   * the turn has none: the guided `strings` resolver and `ctx.locale` see `undefined`, and the model
   * is not told a language. Typically a lookup of the customer's stored preference by phone number.
   * Optional. Called once per inbound message; a value that is not a valid tag, a rejected promise
   * or a throw is ignored (the turn simply has no locale), never fails the message.
   */
  resolveLocale?: (waPhoneNumber: string) => string | undefined | Promise<string | undefined>;
  /**
   * The words the channel writes itself (button titles, "Reply with a number.", skip / ok / cancel,
   * ...) for one inbound message, so a translated flow does not show English controls under
   * translated text. Return only what you want to change; the rest stays English. Called once per
   * inbound message with the language and who is asking; may be async. A throw or an unusable
   * value falls back to English for that message and is logged. See `WhatsAppWords`.
   */
  words?: (context: WhatsAppWordsContext) => Partial<WhatsAppWords> | Promise<Partial<WhatsAppWords>>;
  /**
   * Takes over sending a `media` block (a picture or video a flow or tool showed). Called with the
   * block and who it is for, before the built-in delivery. Return `true` when you sent it yourself
   * (for example by uploading the file to Meta and sending it by media id, which supports files the
   * public link rules cannot, or a video larger than the link limit); return `false` to let the
   * built-in delivery run. A throw is logged and counts as `false`.
   *
   * Built-in delivery: a picture as an image message with its caption; a video file (`.mp4` or
   * `.3gp`) as a video message; any other video address as a text message with the link (WhatsApp
   * shows its own preview). Meta fetches the file from the address itself (the server never does),
   * accepts videos up to 16 MB, and answers with an error for a file it cannot use; that error is
   * caught and the caption with the link is sent as text instead.
   */
  renderMedia?: (media: MediaBlock, context: { waPhoneNumber: string; conversationId: string }) => boolean | Promise<boolean>;
}

/**
 * What createChatbotServer(config) actually takes — ties together every plug-in interface in
 * this package. Implied piecemeal across the design; this is the one shape.
 */
export interface ChatbotServerConfig<TAuthUser = unknown> {
  tools: ToolDefinition<z.ZodType, z.ZodType, TAuthUser>[];
  verifyAuth?: VerifyAuth<TAuthUser>;
  /** Optional per-turn narrowing of the tool registry + dynamic workflow guidance — see
   *  `tool-suggestion.ts`. Runs first, before `verifyAuth`, so it only ever sees the raw
   *  token, never `authUser`. Absent by default: every registered tool is offered every
   *  turn. */
  suggestTools?: SuggestTools;
  /** Provide a Store implementation, or TieredStoreOptions to configure the bundled default. */
  store?: Store | TieredStoreOptions;
  storageAdaptor?: StorageAdaptor;
  processAttachment?: ProcessAttachmentHandler<unknown, TAuthUser>;
  /**
   * The base system prompt for every turn — developer/business-policy trust tier
   * (the design doc → "## Trust model"), never user-controlled.
   *
   * Also accepts a function, resolved once per turn immediately after `verifyAuth` (see
   * `TurnResolutionContext`'s own doc comment) — for prompt text that genuinely varies by who's
   * calling (a per-tenant greeting/name/tone in a multi-tenant self-hosted deployment). Prefer
   * the plain string form when the prompt doesn't vary by caller; reach for the function form
   * only when it does. A per-turn *addition* on top of a shared base prompt (call-order hints,
   * one-off workflow guidance) is usually a better fit for `SuggestTools`'s `workflowPrompt`
   * instead — this field is for the prompt's own identity varying, not incremental guidance.
   */
  systemPrompt: string | ((context: TurnResolutionContext<TAuthUser>) => string | Promise<string>);
  ai: AiConfig<TAuthUser>;
  gateway?: GatewayConfig;
  guardrails?: GuardrailsConfig;
  security?: SecurityConfig;
  whatsapp?: WhatsAppConfig;
  /** End user can download their own transcript. Default retention otherwise: none. */
  letUserDownloadTranscript?: boolean;
}

/**
 * What `createChatbotServer(config)` returns — the request handler to mount (shape owned by
 * whichever `HostingAdapter` built it, `THandler` left generic for the same reason
 * `HostingAdapter` itself does) plus the server-side event surface (`server-events.ts`). Not a
 * new concept: mirrors the widget's own `on`/`off` (`widget-api.ts`) on the backend side.
 */
export interface ChatbotServer<THandler = unknown> {
  handler: THandler;
  on<K extends keyof ServerEventMap>(event: K, listener: (payload: ServerEventMap[K]) => void): void;
  off<K extends keyof ServerEventMap>(event: K, listener: (payload: ServerEventMap[K]) => void): void;
}
