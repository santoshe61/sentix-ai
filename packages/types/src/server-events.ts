import type { ConversationId, TurnId, ToolCallId } from "@sentix-ai/protocol";

/**
 * Server-side observability surface returned by `createSentixServer()` (see
 * `SentixServer.on`/`off` on `backend-config.ts`) — the backend-runtime counterpart to the
 * widget's own `chatbot.on`/`off` (`widget-api.ts`/`widget-events.ts`). Two places in
 * the design doc assume a customer has *some* way to observe something server-side
 * without this existing anywhere yet: "## Rating & conversation close" ("event-only ... whether
 * the customer's backend records it is entirely their own listener's decision") and "##
 * Execution/Security Gateway" ("every gate decision ... is available as an event a customer can
 * observe"). This is that mechanism — a small hand-rolled emitter, same zero-dependency pattern
 * as `apps/ui`'s `WidgetEventBus`, not a new framework concept.
 */
export interface ServerEventMap {
  /** Fires whenever a `RatingSubmission` comes in, regardless of whether `storageAdaptor` is
   *  configured — "event-only by default" (`## Rating & conversation close`) only has teeth if
   *  something like this exists to listen on. If `storageAdaptor` *is* configured, it also gets
   *  `saveFeedback`'d; this event fires either way. */
  rating: RatingEventPayload;
  /** Fires once per Execution/Security Gateway decision — authorized, denied, deduped, timed
   *  out, or failed input/output validation. The "audit" trail `## Execution/Security Gateway`
   *  describes as "available as an event a customer can observe," made concrete. */
  audit: AuditEventPayload;
  /** Fires once a turn's `done` protocol event has been emitted — a structured, per-turn summary
   *  record: total duration, outcome, aggregated LLM usage/cost, and call counts, already
   *  correlated by `turnId` so a listener doesn't have to stitch together this turn's own
   *  `llmCall`/`toolCall` events itself. This is the "structured request log" hook
   *  the design doc → "## Not yet designed" named as a gap — a customer wires this
   *  straight into their own structured logger/tracing span/metrics exporter, one line (or one
   *  span, or one metric emission) per turn, no new logging framework required on our side. */
  turnDone: TurnDoneEventPayload;
  /**
   * Fires once per real LLM call a turn makes — the main generation call (`purpose:
   * "generation"`, usage summed across every step of a multi-step tool-calling turn, matching
   * the Vercel AI SDK's own `StreamTextResult.usage` semantics) and, when content moderation is
   * on, one call per classification (`purpose: "moderation"` — once for the user's input, once
   * per assistant text segment on the way out; `guardrails/moderation.ts`'s own doc comment
   * already calls out that each of these is a real, billable second model call, not a free
   * check). This is the authorable hook for usage-based billing: a deployment wires its own
   * accounting straight into `on("llmCall", ...)`, with real token counts already computed by
   * the AI SDK — no need to wrap the `LanguageModel` itself to intercept usage.
   */
  llmCall: LlmCallEventPayload;
  /**
   * Fires once per tool call a turn makes, success or failure — real per-tool duration and
   * error visibility without building a tracing subsystem; a customer wires this into whatever
   * logging/APM/metrics stack they already run, same "framework defines the hook, customer
   * authors the behavior" shape as every other plug-in interface in this package. Complements
   * `audit` rather than duplicating it: `audit` is about whether a call was *authorized to run*
   * (the Gateway's gate decision); this is about what happened once it *did* run.
   */
  toolCall: ToolCallEventPayload;
  /**
   * Opt-in, human-debugging channel: fires once per real AI call this turn makes (mirroring
   * `llmCall`'s own "generation + each moderation classification" coverage) carrying the
   * actual prompt content sent and the actual raw text received — the "what did we really send
   * and get back" visibility `llmCall`'s usage/duration numbers alone don't give a developer
   * trying to understand their bot's behavior. One line gets it into a terminal:
   * `server.on("promptExchange", (e) => console.log(e))`.
   *
   * Deliberately a **separate** event from `llmCall`, not an extra field bolted onto it —
   * `llmCall` is billing/usage-observability data a customer might pipe straight into a
   * metrics/billing pipeline; bundling full prompt/response text into every `llmCall` listener
   * would force that pipeline to also receive potentially large, and potentially sensitive,
   * conversation content it never asked for. Same "different data, different stakes, keep
   * interfaces independently optional" reasoning the design doc already uses to justify
   * keeping `Store` and `storageAdaptor` separate.
   *
   * The framework has no opinion on where a customer's own listener sends this — same "the hook
   * is ours, what you do with it is yours" boundary as every other customer-authored
   * listener/hook in this package. Logging real conversation content means whatever the
   * customer does with those logs (write to a file, ship to a log aggregator, ...) is subject
   * to their own data-handling obligations, same as any other place this framework hands them
   * real user content (e.g. `storageAdaptor`).
   */
  promptExchange: PromptExchangeEventPayload;
  /**
   * Guided mode only (`createSentixGuidedServer`): fires once per turn after the engine decided which
   * node to show, saying how the user's input was interpreted. Useful to see which free-text
   * phrases fail to match (`matchedBy: "none"`) and should become `phrases` in the flow.
   */
  guidedStep: GuidedStepEventPayload;
}

export interface GuidedStepEventPayload {
  conversationId: ConversationId;
  turnId: TurnId;
  /** The node the engine moved to (or stayed on). */
  nodeId: string;
  /** How the input was interpreted, in the engine's order of precedence. `"none"` means
   *  nothing matched and the fallback node was shown. */
  matchedBy: "selection" | "label" | "command" | "phrase" | "fuzzy" | "none";
}

/**
 * Normalized across `generateText`/`streamText` usage shapes. The AI SDK types every usage
 * field `number | undefined` — a provider that didn't report a given figure at all, not "zero
 * of it" — but a billing/metrics listener needs a number to sum on every event, not a value to
 * null-check each time, so an unreported figure is coerced to `0` here.
 */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface LlmCallEventPayload {
  conversationId: ConversationId;
  turnId: TurnId;
  purpose: "generation" | "moderation";
  usage: TokenUsage;
  durationMs: number;
}

export interface ToolCallEventPayload {
  conversationId: ConversationId;
  turnId: TurnId;
  toolCallId: ToolCallId;
  name: string;
  durationMs: number;
  /** Present only when the call failed — `execute()` threw, timed out, or failed input/output
   *  validation. Stringified rather than the raw thrown value: this event reaches customer
   *  logging/metrics code that may serialize it (e.g. into a log line), and an arbitrary thrown
   *  value isn't guaranteed to be. */
  error?: string;
}

export interface PromptExchangeEventPayload {
  conversationId: ConversationId;
  turnId: TurnId;
  purpose: "generation" | "moderation";
  /** The turn's assembled system prompt — present only for `purpose: "generation"`; a
   *  moderation classifier call has no system prompt of its own (see `moderation.ts`'s
   *  `buildPrompt`), so this is omitted rather than duplicating the classifier prompt into it. */
  systemPrompt?: string;
  /**
   * A plain `{role, content}[]` shape, not the Vercel AI SDK's own `ModelMessage` type — keeps
   * this package free of a new dependency on the `ai` package just for an observability event
   * type. For `purpose: "generation"`, the turn's prior history plus the current user message;
   * for `purpose: "moderation"`, a single-element array holding the classifier's own prompt —
   * kept uniform across both purposes rather than a different shape per purpose.
   */
  messages: Array<{ role: string; content: string }>;
  /** The model's raw text response — the full assistant reply for `purpose: "generation"`, or
   *  the classifier's raw (pre-parsed) response text for `purpose: "moderation"`. */
  responseText: string;
}

export interface RatingEventPayload {
  conversationId: ConversationId;
  score: 1 | 2 | 3 | 4 | 5;
  feedback?: string;
}

/** `toolCallId` is absent for a decision made before a specific tool call exists yet (e.g. a
 *  turn-level rate-limit denial) — present for every per-tool-call gate decision. */
export interface AuditEventPayload {
  conversationId: ConversationId;
  turnId: TurnId;
  toolCallId?: ToolCallId;
  decision: "authorized" | "denied" | "deduped" | "timed_out" | "validation_failed";
  /** Human-readable detail — e.g. which tool, which validation error, which rate-limit rule. */
  detail?: string;
}

export interface TurnDoneEventPayload {
  conversationId: ConversationId;
  turnId: TurnId;
  /** Wall-clock time from when this turn started processing to when its `done` protocol event
   *  was emitted — every gate, moderation check, tool call, and generation step this turn made,
   *  not just the model call(s) alone. */
  durationMs: number;
  /** `"error"` covers every rejection path a turn can take — auth, rate limit, moderation,
   *  attachment verification, or a genuine Agent Runtime failure — the same set `error` maps to
   *  in `error`'s doc comment. A turn that completes with a moderated/refused assistant reply is
   *  still `"success"`: the turn itself finished normally, same distinction the protocol's own
   *  `error` vs. flagged-output-swap behavior already draws (see `guardrails/moderation.ts`). */
  outcome: "success" | "error";
  /** Present only when `outcome` is `"error"` — the same category/code/message a client-side
   *  `error` protocol event carries for this turn (`packages/protocol/src/error.ts`). */
  error?: { category: string; code: string; message: string };
  /**
   * Summed across every `llmCall` this turn made — generation and, when content moderation is
   * on, every classification call too, since both are real billable model calls
   * (`llmCall`'s own doc comment). Already aggregated so a listener building a per-turn cost log
   * line doesn't have to correlate individual `llmCall` events by `turnId` itself; a listener
   * that wants the generation/moderation split still has `on("llmCall", ...)` for that.
   */
  usage: TokenUsage;
  /** How many `llmCall` events this turn fired — 1 with moderation off and no multi-step tool
   *  calling, more otherwise. */
  llmCallCount: number;
  /** How many `toolCall` events this turn fired, success or failure. */
  toolCallCount: number;
}
