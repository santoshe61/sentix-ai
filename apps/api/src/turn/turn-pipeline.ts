import type {
  ChatEvent,
  ChatStreamMessage,
  ChatTurnRequest,
  SignedMessage,
  TranscriptEntry,
} from "@sentix-ai/protocol";
import { GUIDED_START_VALUE, isVerifiedHistoryEntry, estimateTokens } from "@sentix-ai/protocol";
import type {
  AttachmentInput,
  ExecutionGateway,
  GatewayConfig,
  GuardrailsConfig,
  ProcessAttachmentHandler,
  Store,
  StorageAdaptor,
  SuggestTools,
  TokenUsage,
  ToolDefinition,
  ToolSuggestion,
  TurnResolutionContext,
  VerifyAuth,
} from "@sentix-ai/types";
import type { LanguageModel } from "ai";
import { describeUiBlockForHistory } from "./ui-history.js";
import { checkPendingAnswer, isQuestionBlock, rememberQuestion } from "./pending-question.js";
import { textWithForm, textWithReplyContext } from "./reply-context.js";
import { mapHistoryToModelMessages, runTurn } from "../agent-runtime/run-turn.js";
import { buildProcessAttachmentTool } from "../agent-runtime/process-attachment-tool.js";
import { buildRequestOriginalAttachmentTool } from "../agent-runtime/request-original-attachment-tool.js";
import { buildSystemPrompt, selectAvailableTools } from "../agent-runtime/system-prompt.js";
import { signMessage, verifyMessage } from "../transcript/sign.js";
import { attachmentError, authzError, moderationError, rateLimitError, timeoutError, toChatError, validationError } from "../errors/chat-error.js";
import { claimConversation } from "../auth/user-binding.js";
import { moderateContent, moderateWithModel } from "../guardrails/moderation.js";
import { verifyAttachments } from "../guardrails/attachment-security.js";
import { ServerEventBus } from "../server-event-bus.js";
import { hasToken, tokenRejectedSignal } from "../signals.js";

/**
 * Every default below is a plain numeric literal, deliberately — this module never reads
 * `process.env` itself to pick a value. A customer who wants an environment-driven limit sets
 * it explicitly in their own `createChatbotServer({ guardrails: { executionLimits: { ... } } })`
 * call; the framework never auto-detects or reads env vars on its own. Exported so
 * `config/validate.ts`'s startup-info messages and `server.ts`'s handshake closure reference
 * the same numbers actually enforced here, rather than duplicating them.
 */
export const DEFAULT_MAX_TOOL_CALL_ITERATIONS = 20;
/** `GuardrailsConfig.executionLimits.maxResponseTokens` fallback — caps one generation call's
 *  output via the AI SDK's own `maxOutputTokens` (`agent-runtime/run-turn.ts`). 4096, not a
 *  smaller "just enough for a sentence or two" number: `maxOutputTokens` is a hard cutoff, not a
 *  length hint — the AI SDK stops generation the instant it's hit, mid-word if that's where the
 *  cursor happens to be, with no chance for the model to wrap up cleanly. A structured answer
 *  (a markdown table, a multi-item list) burns tokens much faster than plain prose for the same
 *  amount of actual content, so a tight cap here reads to the end user as a broken response, not
 *  a cost control. Real protection against runaway generation still belongs here — this is a
 *  ceiling, not "no limit" — just one sized for a normal answer to actually finish inside it. */
export const DEFAULT_MAX_RESPONSE_TOKENS = 4096;
/** `GuardrailsConfig.executionLimits.maxUserInputTokens` fallback — rejects a user-authored
 *  turn before the model ever sees it once `estimateTokens(message.content)` exceeds this. */
export const DEFAULT_MAX_USER_INPUT_TOKENS = 2000;
/** `GatewayConfig.timeouts.turnBudgetMs` fallback — the whole turn's wall-clock budget, not
 *  just a single tool call (`GatewayConfig.timeouts.toolMs` already covers that separately). */
export const DEFAULT_TURN_BUDGET_MS = 60_000;

export interface TurnPipelineDeps<TAuthUser> {
  tools: ToolDefinition<any, any, TAuthUser>[];
  verifyAuth?: VerifyAuth<TAuthUser>;
  suggestTools?: SuggestTools;
  store: Store;
  storageAdaptor?: StorageAdaptor;
  processAttachment?: ProcessAttachmentHandler<unknown, TAuthUser>;
  gateway: ExecutionGateway<TAuthUser>;
  events: ServerEventBus;
  /** Static or resolved-per-turn, immediately after `verifyAuth` — mirrors
   *  `AiConfig.model`/`ChatbotServerConfig.systemPrompt`'s own union type; see
   *  `TurnResolutionContext`'s doc comment for why. */
  model: LanguageModel | ((context: TurnResolutionContext<TAuthUser>) => LanguageModel | Promise<LanguageModel>);
  temperature?: number;
  systemPrompt: string | ((context: TurnResolutionContext<TAuthUser>) => string | Promise<string>);
  gatewayConfig: GatewayConfig;
  guardrails: GuardrailsConfig;
  signingSecret: string;
}

/**
 * Runs exactly one turn end-to-end, in the order the design doc → "## Turn lifecycle"
 * specifies: `suggestTools` (fail-open) → `verifyAuth` (fail-closed) → rate limit → attachment
 * security verification → input content moderation → Agent Runtime (with per-text-segment
 * output moderation) → `done`. Every `ChatStreamMessage` it produces is handed to `emitMessage`,
 * in order; this function resolves once the turn is fully finished (including its `done`/`error`
 * event), it never throws — a failure becomes an `error` event followed by `done`, same as any
 * other turn outcome, so the caller (the Web channel) doesn't need its own top-level try/catch.
 *
 * `attachmentFiles` is this turn's id → raw-bytes map, built by `mounted-adapter.ts` from a
 * multipart request (empty/absent for a plain-JSON turn, the common case). A turn whose
 * `request.attachments` is non-empty but `deps.processAttachment` isn't configured fails fast
 * with a `validationError` rather than silently discarding the user's files — per
 * the design doc → "## Attachments", `processAttachment` is a *required* handler once
 * attachments are actually in use, not an optional one. Every attachment then goes through
 * `guardrails/attachment-security.ts`'s `verifyAttachments` — placed after the cheap
 * `verifyAuth`/rate-limit gates (a customer's own `scanAttachment` hook can be a real networked
 * call, same reasoning `moderateWithModel`'s placement below already follows) but before
 * anything attachment-related is exposed to the model at all: a failure here rejects the whole
 * turn with an `attachmentError`, before the `requestOriginalAttachment`/`processAttachment`
 * tools are even registered.
 *
 * Content moderation (`guardrails/moderation.ts`) reuses `deps.model` itself as the classifier —
 * a flagged user message rejects the turn with a `moderationError` before the Agent Runtime ever
 * runs; a flagged assistant text segment is swapped for a generic refusal rather than dropped,
 * so the turn still completes normally from the user's point of view.
 */
export async function runTurnPipeline<TAuthUser>(
  deps: TurnPipelineDeps<TAuthUser>,
  request: ChatTurnRequest,
  emitMessage: (message: ChatStreamMessage) => void,
  signal: AbortSignal,
  attachmentFiles?: Map<string, AttachmentInput>,
): Promise<void> {
  const turnStartedAt = Date.now();
  const turnSequence = await deps.store.incr(`turnSequence:${request.conversationId}`, COUNTER_TTL_SECONDS);

  const emitEvent = (event: ChatEvent): void => {
    emitMessage({
      conversationId: request.conversationId,
      turnId: request.turnId,
      turnSequence,
      timestamp: new Date().toISOString(),
      event,
    });
  };

  // Accumulated across every `llmCall`/`toolCall` this turn fires (moderation's own classifier
  // calls included, via `classify` below, same as the main generation call) — folded into the
  // `turnDone` summary event once the turn finishes, so a listener building a per-turn structured
  // log line doesn't have to correlate this turn's individual events by `turnId` itself. Declared
  // here, not inside a helper, since every emission site below (classify's onUsage, runTurn's
  // onUsage/onToolCall) needs to close over the same mutable totals.
  const usageTotal: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  let llmCallCount = 0;
  let toolCallCount = 0;
  const recordUsage = (usage: TokenUsage): void => {
    usageTotal.inputTokens += usage.inputTokens;
    usageTotal.outputTokens += usage.outputTokens;
    usageTotal.totalTokens += usage.totalTokens;
    llmCallCount += 1;
  };

  // Wall-clock budget for the *whole* turn — distinct from GatewayConfig.timeouts.toolMs, which
  // only bounds a single tool call. A derived AbortController aborts when either the caller's
  // own `signal` aborts (preserved, existing behavior) or the budget elapses; `turnTimedOut`
  // lets the catch block below tell "our own budget fired" apart from any other failure, so it
  // can report a `timeout` ChatError instead of a generic one.
  const turnBudgetMs = deps.gatewayConfig.timeouts?.turnBudgetMs ?? DEFAULT_TURN_BUDGET_MS;
  const turnController = new AbortController();
  const onCallerAbort = (): void => turnController.abort();
  signal.addEventListener("abort", onCallerAbort, { once: true });
  let turnTimedOut = false;
  const budgetTimer = setTimeout(() => {
    turnTimedOut = true;
    turnController.abort();
  }, turnBudgetMs);

  try {
    // A widget configured with `features.startOnOpen` (meant for the guided server) sends this
    // reserved empty turn when it opens. An LLM server has nothing to say until the user does, so
    // it answers with a bare `done`: no model call, nothing stored, no cost. Only the exact start
    // shape is ignored; anything else with the reserved value still goes through the normal gates.
    if (request.message.selection?.value === GUIDED_START_VALUE && request.message.content === "") {
      emitEvent({ type: "done", turnId: request.turnId });
      deps.events.emit("turnDone", {
        conversationId: request.conversationId,
        turnId: request.turnId,
        durationMs: Date.now() - turnStartedAt,
        outcome: "success",
        usage: usageTotal,
        llmCallCount: 0,
        toolCallCount: 0,
      });
      return;
    }

    // Cheapest possible gate, first — before even suggestTools — so a pathologically large
    // paste never reaches anything that costs real work (a customer's own suggestTools
    // callback, verifyAuth, moderation's classifier call, or the model itself). Only the end
    // user's own typed content is checked, same "user-authored only" scoping the moderation
    // check below already uses — a `programmatic` turn is developer/business-policy tier.
    if (request.message.source === "user") {
      const maxInputTokens = deps.guardrails.executionLimits?.maxUserInputTokens ?? DEFAULT_MAX_USER_INPUT_TOKENS;
      if (estimateTokens(textWithReplyContext(request.message)) > maxInputTokens) {
        throw validationError(
          "input_too_long",
          `Message is too long (estimated over ${maxInputTokens} tokens).`,
        );
      }
    }

    if (request.attachments && request.attachments.length > 0 && !deps.processAttachment) {
      // Per the design doc → "## Attachments": processAttachment is a *required* handler
      // once attachments are actually in use. Failing the turn loudly beats silently discarding
      // the user's files with no explanation.
      throw validationError(
        "attachments_without_handler",
        "This turn included attachments, but no processAttachment handler is configured",
      );
    }

    const suggestion = await runSuggestTools(deps, request);
    const authUser = await runVerifyAuth(deps, request);
    // A token the client presented but `verifyAuth` did not accept (expired, revoked, invalid): tell
    // the page, so it can sign the user out. An anonymous visitor (no token) is told nothing.
    if (deps.verifyAuth && authUser === undefined && hasToken(request.token)) emitEvent(tokenRejectedSignal());
    await enforceRateLimits(deps, request, authUser);

    // Resolved once, right here — the one point in the pipeline where both `authUser` (just
    // resolved above) and the rest of the turn's identity are available, and early enough that
    // every downstream use of the model (moderation's classifier included) sees the same
    // resolved instance. See `TurnResolutionContext`'s doc comment for why this exists: a
    // customer deployment that's itself multi-tenant can vary the model/prompt by `authUser`
    // without running a separate `createChatbotServer()` instance per tenant.
    const resolutionContext: TurnResolutionContext<TAuthUser> = {
      conversationId: request.conversationId,
      turnId: request.turnId,
      token: request.token,
      authUser,
      locale: request.locale,
    };
    const model = typeof deps.model === "function" ? await deps.model(resolutionContext) : deps.model;
    const baseSystemPrompt = typeof deps.systemPrompt === "function" ? await deps.systemPrompt(resolutionContext) : deps.systemPrompt;

    if (request.attachments && request.attachments.length > 0) {
      const verification = await verifyAttachments(request.attachments, attachmentFiles ?? new Map(), deps.guardrails.attachmentSecurity);
      if (!verification.ok) {
        throw attachmentError("attachment_verification_failed", verification.reason ?? "One or more attachments failed verification.");
      }
    }

    // An answer to a question card is checked against the rules of the card THIS server sent
    // (remembered in the Store, never taken from the request), before moderation or the model cost
    // anything. A failed answer is refused with the reason and the same question is shown again;
    // the model is not called and nothing is stored in the history. A passing answer clears the
    // pending question and the turn carries on as normal.
    const pending = await checkPendingAnswer(deps.store, request);
    if (pending) {
      emitEvent({ type: "text", content: pending.issue.message });
      emitEvent({ type: "ui", block: pending.question });
      emitEvent({ type: "done", turnId: request.turnId });
      deps.events.emit("turnDone", {
        conversationId: request.conversationId,
        turnId: request.turnId,
        durationMs: Date.now() - turnStartedAt,
        outcome: "success",
        usage: usageTotal,
        llmCallCount: 0,
        toolCallCount: 0,
      });
      return;
    }

    // One classifier closure reused for both the input check here and the per-text-segment
    // output check inside `emit` below — both go through the same deployment-configured model
    // (`moderateWithModel`'s own doc comment on "reuse the AI SDK itself"). Deliberately placed
    // after the cheap gates above (verifyAuth, rate limiting): moderation is a real LLM call,
    // and an unauthenticated or rate-limited request shouldn't pay for one before being
    // rejected anyway.
    const classify = moderateWithModel(
      model,
      (usage, durationMs) => {
        recordUsage(usage);
        deps.events.emit("llmCall", { conversationId: request.conversationId, turnId: request.turnId, purpose: "moderation", usage, durationMs });
      },
      (data) => {
        deps.events.emit("promptExchange", {
          conversationId: request.conversationId,
          turnId: request.turnId,
          purpose: "moderation",
          messages: [{ role: "user", content: data.prompt }],
          responseText: data.responseText,
        });
      },
    );

    // Only the end user's own typed content is checked — a `programmatic` turn
    // (`sendMessage(msg, true)`) originates from the host page's own JS, developer/business
    // policy tier per the design doc → "## Trust model", not end-user free text.
    if (request.message.source === "user") {
      const inputCheck = await moderateContent(textWithReplyContext(request.message), deps.guardrails.moderation?.categories, classify);
      if (inputCheck.flagged) {
        throw moderationError(
          "input_moderation_blocked",
          `This message was blocked by content moderation (categories: ${inputCheck.categories.join(", ")})`,
        );
      }
    }

    const { history, maxStoredSequence } = await loadStoredHistory(deps, request);
    if (deps.storageAdaptor) {
      // B1: the counter lives in the `Store`, which can be empty after a restart or an expiry,
      // while the stored conversation still holds earlier messages. Starting again from 1 would
      // make the adaptor overwrite them (it upserts on conversation id + sequence). Raise the
      // counter to the highest stored sequence first, so the next number is always a new one.
      await seedMessageSequence(deps.store, request.conversationId, maxStoredSequence);
      await deps.storageAdaptor.saveMessage(request.conversationId, {
        role: "user",
        // A shared place or a submitted form is part of what the user said, so the stored history
        // (and with it every later turn) keeps it, written the same way the model saw it this turn.
        content: textWithForm(request.message),
        turnId: request.turnId,
        sequence: await deps.store.incr(`messageSequence:${request.conversationId}`, COUNTER_TTL_SECONDS),
      });
    }

    // The auto-registered processAttachment tool is per-turn, not part of the customer's own
    // static deps.tools registry — it closes over exactly this turn's attachmentFiles map (see
    // buildProcessAttachmentTool's doc comment for why that lives in a closure rather than on
    // ToolExecutionContext generically).
    let tools = deps.processAttachment
      ? [
          ...deps.tools,
          buildProcessAttachmentTool(deps.processAttachment, attachmentFiles ?? new Map(), deps.gatewayConfig.timeouts?.attachmentProcessingMs),
        ]
      : deps.tools;

    // Only registered when this turn actually has something to offer it — an attachment the
    // widget reported an `original` for (see buildRequestOriginalAttachmentTool's own doc
    // comment). Mirrors processAttachment's own conditional registration above.
    const hasOriginals = request.attachments?.some((a) => a.original) ?? false;
    if (hasOriginals) {
      const metadataById = new Map((request.attachments ?? []).map((a) => [a.id, a]));
      tools = [...tools, buildRequestOriginalAttachmentTool(metadataById)];
    }

    const availableTools = selectAvailableTools(tools, suggestion);
    const systemPrompt = buildSystemPrompt({
      systemPrompt: baseSystemPrompt,
      availableTools,
      workflowPrompt: suggestion?.workflowPrompt,
      locale: request.locale,
      topicScope: deps.guardrails.topicScope,
      attachments: request.attachments,
    });

    await runTurn({
      model,
      temperature: deps.temperature,
      systemPrompt,
      history: mapHistoryToModelMessages(history),
      // A quoted message (WhatsApp swipe-reply) goes in front as one "In reply to: ..." line. The
      // stored history above keeps only what the user typed.
      userMessage: textWithReplyContext(request.message),
      availableTools,
      gateway: deps.gateway,
      toolTimeoutMs: deps.gatewayConfig.timeouts?.toolMs,
      maxToolCallIterations: deps.guardrails.executionLimits?.maxToolCallIterations ?? DEFAULT_MAX_TOOL_CALL_ITERATIONS,
      maxResponseTokens: deps.guardrails.executionLimits?.maxResponseTokens ?? DEFAULT_MAX_RESPONSE_TOKENS,
      turnContext: {
        conversationId: request.conversationId,
        turnId: request.turnId,
        token: request.token,
        authUser,
      },
      signal: turnController.signal,
      onUsage: (usage, durationMs) => {
        recordUsage(usage);
        deps.events.emit("llmCall", { conversationId: request.conversationId, turnId: request.turnId, purpose: "generation", usage, durationMs });
      },
      onToolCall: (payload) => {
        toolCallCount += 1;
        deps.events.emit("toolCall", { conversationId: request.conversationId, turnId: request.turnId, ...payload });
      },
      onPromptExchange: (data) => {
        deps.events.emit("promptExchange", { conversationId: request.conversationId, turnId: request.turnId, purpose: "generation", ...data });
      },
      emit: async (event) => {
        if (event.type === "text") {
          // Checked per text segment, not once for the whole turn — a multi-step tool-calling
          // turn can produce more than one `text` event, and each is its own independent piece
          // of model-generated content reaching the client. A flagged segment is swapped for a
          // generic refusal rather than dropped or turned into an `error` — the turn still
          // completes normally from the user's point of view, same shape a real moderation
          // system's output filter takes.
          const outputCheck = await moderateContent(event.content, deps.guardrails.moderation?.categories, classify);
          const content = outputCheck.flagged ? "I can't help with that." : event.content;
          const signed = await persistAssistantText(deps, request, content);
          emitEvent(signed ? { ...event, content, signed } : { ...event, content });
          return;
        }
        if (event.type === "ui") {
          // B5: remember what the visitor was shown. A question rendered as a form is not
          // assistant text, so without this the next turn holds the answer and not the question.
          // Remember a question card so the visitor's answer can be checked against it next turn.
          if (isQuestionBlock(event.block)) await rememberQuestion(deps.store, request.conversationId, event.block);
          const description = describeUiBlockForHistory(event.block);
          const signed = description ? await persistAssistantText(deps, request, description) : undefined;
          emitEvent(signed ? { ...event, signed } : event);
          return;
        }
        emitEvent(event);
      },
    });

    emitEvent({ type: "done", turnId: request.turnId });
    deps.events.emit("turnDone", {
      conversationId: request.conversationId,
      turnId: request.turnId,
      durationMs: Date.now() - turnStartedAt,
      outcome: "success",
      usage: usageTotal,
      llmCallCount,
      toolCallCount,
    });
  } catch (caught) {
    // `turnTimedOut` distinguishes "our own budget timer fired" (which manifests as an abort
    // exception indistinguishable in shape from a client disconnect) from any other failure —
    // only in that specific case is this reported as a `timeout` ChatError instead of whatever
    // `toChatError` would otherwise infer from the raw abort exception.
    const chatError = turnTimedOut
      ? timeoutError("turn_budget_exceeded", `Turn exceeded the maximum allowed duration of ${turnBudgetMs}ms.`).chatError
      : toChatError(caught);
    emitEvent({ type: "error", error: chatError });
    // A turn that failed still finished — `done` is the only completion signal
    // (the design doc → "## Error taxonomy": clients must not infer success from the
    // *absence* of `error`, but they also must not treat an `error` as leaving the turn
    // "still running"). The widget's own composerLocked/activeTurnId reset on `done`.
    emitEvent({ type: "done", turnId: request.turnId });
    deps.events.emit("turnDone", {
      conversationId: request.conversationId,
      turnId: request.turnId,
      durationMs: Date.now() - turnStartedAt,
      outcome: "error",
      error: { category: chatError.category, code: chatError.code, message: chatError.message },
      usage: usageTotal,
      llmCallCount,
      toolCallCount,
    });
  } finally {
    clearTimeout(budgetTimer);
    signal.removeEventListener("abort", onCallerAbort);
  }
}

async function runSuggestTools<TAuthUser>(deps: TurnPipelineDeps<TAuthUser>, request: ChatTurnRequest): Promise<ToolSuggestion | null> {
  if (!deps.suggestTools) return null;
  try {
    return await deps.suggestTools(request.message.content, {
      conversationId: request.conversationId,
      turnId: request.turnId,
      token: request.token,
    });
  } catch {
    // Fails open, deliberately — see ToolSuggestion's doc comment: availability matters more
    // than exclusion here, the opposite failure direction from verifyAuth below.
    return null;
  }
}

/**
 * Resolves who is calling, and applies the conversation-ownership rule (S4).
 *
 * B2: `verifyAuth` is a convenience, not a gate. A `null` result means "anonymous visitor" and
 * the turn goes on with `authUser: undefined`; the tools that declare `requiresAuth` are what
 * refuse anonymous callers. (It used to throw `auth/unauthenticated` here, so a visitor could
 * never chat in order to log in.) An error thrown BY `verifyAuth` still fails the turn.
 *
 * S4: when `verifyAuth` is configured, a conversation belongs to the first verified user who
 * speaks in it. Anyone else holding the conversation id, and an anonymous caller after the owner
 * logged out, is refused with an `authz` error. An anonymous conversation is open, and a user who
 * logs in during it becomes its owner.
 */
async function runVerifyAuth<TAuthUser>(deps: TurnPipelineDeps<TAuthUser>, request: ChatTurnRequest): Promise<TAuthUser | undefined> {
  if (!deps.verifyAuth) return undefined;
  const authUser = (await deps.verifyAuth(request.token, { conversationId: request.conversationId })) ?? undefined;
  if (!(await claimConversation(deps.store, request.conversationId, authUser))) {
    throw authzError("conversation_not_available", "This conversation is not available. Please start a new one.");
  }
  return authUser;
}

/**
 * `rateLimits.perSession` (keyed by `conversationId`) and `rateLimits.perUser` (keyed by the raw
 * `token`) are enforced here. `perIp` belongs at the HTTP layer instead (see
 * `hosting/mounted-adapter.ts`, which has the request's actual remote address); `perEndpoint`/
 * `perTool` still need a concept (an endpoint registry, per-tool cost tracking) this pass doesn't
 * build — tracked as a follow-up, not silently unenforced without a trace.
 *
 * `perUser` only applies once `verifyAuth` has actually resolved an `authUser` — "per user" means
 * a verified identity, not just any caller who attached *some* token. It's keyed by the raw
 * `token` itself (via `JSON.stringify`, since `token` can be any shape per
 * the design doc's `# Authentication`), not by `authUser`: `TAuthUser` is a customer-
 * defined generic the framework can't introspect for a stable id field, while `token` — having
 * just verified successfully — is already a reliable per-caller identifier. The one known
 * imperfection, stated plainly rather than hidden: a token that rotates (e.g. a refreshed JWT)
 * starts a fresh rate-limit bucket, since the new token string hashes differently. Acceptable for
 * a fail-safe limit; a customer needing exact identity continuity across token rotations should
 * key their own external rate limiting off `authUser` directly instead.
 */
async function enforceRateLimits<TAuthUser>(deps: TurnPipelineDeps<TAuthUser>, request: ChatTurnRequest, authUser: TAuthUser | undefined): Promise<void> {
  const sessionRule = deps.gatewayConfig.rateLimits?.perSession;
  if (sessionRule) {
    const count = await deps.store.incr(`rateLimit:session:${request.conversationId}`, sessionRule.windowSeconds);
    if (count > sessionRule.limit) {
      throw rateLimitError("session_rate_limit_exceeded", `More than ${sessionRule.limit} turns in ${sessionRule.windowSeconds}s for this conversation`);
    }
  }

  const userRule = deps.gatewayConfig.rateLimits?.perUser;
  if (userRule && authUser !== undefined) {
    const key = `rateLimit:user:${JSON.stringify(request.token)}`;
    const count = await deps.store.incr(key, userRule.windowSeconds);
    if (count > userRule.limit) {
      throw rateLimitError("user_rate_limit_exceeded", `More than ${userRule.limit} turns in ${userRule.windowSeconds}s for this user`);
    }
  }
}

/**
 * Client-held history (no `storageAdaptor`): verifies every `transcriptSoFar` entry's
 * signature, drops any assistant/tool entry that doesn't verify — never relabels it as user
 * content (`isVerifiedHistoryEntry`'s own contract). Server-held history (`storageAdaptor`
 * configured): loads the backend's own copy instead, ignoring whatever the client sent (the
 * client only needs to send a `conversationId` reference in that mode).
 *
 * Also rejects a signed entry whose own embedded `conversationId` doesn't match
 * `request.conversationId` — `verifyMessage` alone only proves an entry's fields weren't
 * tampered with *relative to each other*, not that it belongs to *this* conversation. Without
 * this check, a signed entry legitimately issued for conversation A would still verify
 * successfully if replayed into conversation B's `transcriptSoFar` (its signature covers its
 * own embedded conversationId, which still matches itself), letting foreign assistant/tool
 * content masquerade as this conversation's own history — exactly the "cross-conversation
 * replay" `SignedMessage`'s own doc comment (`packages/protocol/src/transcript.ts`) claims
 * `sequence` makes detectable, which is only true once this check is in place too.
 */
export async function loadHistory<TAuthUser>(
  deps: TurnPipelineDeps<TAuthUser>,
  request: ChatTurnRequest,
): Promise<Array<{ role: "user" | "assistant" | "tool"; content: string }>> {
  return (await loadStoredHistory(deps, request)).history;
}

/**
 * Same as `loadHistory`, and also reports the highest `sequence` found in the stored
 * conversation (server-held mode only; `0` when there is none, and always `0` in client-held
 * mode). The pipeline uses that number to keep new message sequences above the stored ones (B1).
 */
async function loadStoredHistory<TAuthUser>(
  deps: TurnPipelineDeps<TAuthUser>,
  request: ChatTurnRequest,
): Promise<{ history: Array<{ role: "user" | "assistant" | "tool"; content: string }>; maxStoredSequence: number }> {
  if (deps.storageAdaptor) {
    const loaded = await deps.storageAdaptor.loadConversation(request.conversationId);
    const messages = loaded?.messages ?? [];
    return {
      history: messages.map((entry) => ({ role: entry.role, content: entry.content })),
      maxStoredSequence: messages.reduce((max, entry) => (entry.sequence > max ? entry.sequence : max), 0),
    };
  }

  const entries = request.transcriptSoFar ?? [];
  const verified: TranscriptEntry[] = entries.filter((entry) =>
    isVerifiedHistoryEntry(
      entry,
      (signed) => signed.conversationId === request.conversationId && verifyMessage(signed, deps.signingSecret),
    ),
  );
  return { history: verified.map((entry) => ({ role: entry.role, content: entry.content })), maxStoredSequence: 0 };
}

/**
 * How long the per-conversation `turnSequence:` and `messageSequence:` counters live after their
 * last creation (S7): 30 days. Before this they never expired, so every conversation left two
 * keys behind forever. Expiry is safe: in server-held mode `seedMessageSequence` rebuilds the
 * message counter from the stored conversation, and `turnSequence` only orders the events of
 * turns that are still in flight.
 */
const COUNTER_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * Makes sure the `messageSequence:` counter of a conversation is at least `storedMax`, so the
 * next `incr` returns a number no stored message has used (B1). Does nothing when the counter is
 * already ahead, or when there is nothing stored.
 *
 * Not atomic: two turns of the SAME conversation starting in the same instant could both read an
 * old value. Turns of one conversation are sequential in practice (the widget locks the composer
 * until `done`), and the worst outcome is a re-used sequence number, not a crash.
 */
async function seedMessageSequence(store: Store, conversationId: string, storedMax: number): Promise<void> {
  if (storedMax <= 0) return;
  const key = `messageSequence:${conversationId}`;
  const current = await store.get(key);
  if (typeof current !== "number" || current < storedMax) {
    await store.set(key, storedMax, COUNTER_TTL_SECONDS);
  }
}

/**
 * Persists (server-held mode) and/or signs (client-held mode) one assistant text message.
 * @returns The `SignedMessage` to attach to the outgoing `TextEvent.signed` — only in
 *   client-held mode (no `storageAdaptor`); `undefined` in server-held mode, where the backend's
 *   own copy is authoritative and the client has no need to hold or resend a signed copy.
 */
async function persistAssistantText<TAuthUser>(
  deps: TurnPipelineDeps<TAuthUser>,
  request: ChatTurnRequest,
  content: string,
): Promise<SignedMessage | undefined> {
  const sequence = await deps.store.incr(`messageSequence:${request.conversationId}`, COUNTER_TTL_SECONDS);
  const base: Omit<SignedMessage, "signature"> = {
    role: "assistant",
    content,
    conversationId: request.conversationId,
    turnId: request.turnId,
    sequence,
  };

  if (deps.storageAdaptor) {
    await deps.storageAdaptor.saveMessage(request.conversationId, { ...base, signature: "" });
    return undefined;
  }

  return signMessage(base, deps.signingSecret);
}
