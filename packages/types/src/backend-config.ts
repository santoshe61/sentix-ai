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
