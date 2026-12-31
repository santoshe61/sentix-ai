import type { RequestListener } from "node:http";
import { estimateTokens, isLocationAnswer, type ChatEvent, type HandshakeInfo, type ChatTurnRequest, type ChatStreamMessage } from "@sentix-ai/protocol";
import type { AttachmentInput, SentixServer, GuidedFile, GuidedServerConfig, Store } from "@sentix-ai/types";
import { TieredStore } from "./store/tiered-store.js";
import { ServerEventBus } from "./server-event-bus.js";
import { createMountedHandler, DEFAULT_MAX_MULTIPART_BODY_BYTES } from "./hosting/mounted-adapter.js";
import { SENTIX_VERSION } from "./version.js";
import { createWhatsAppHandler, WHATSAPP_WEBHOOK_PATH } from "./hosting/whatsapp-adapter.js";
import { createCancelAuthorizer, handleResumeRequest, wrapEmitWithResumeRecording } from "./turn/resume.js";
import { authorizeRating, handleRating } from "./rating/rating.js";
import { verifyAttachments } from "./guardrails/attachment-security.js";
import { ChatRuntimeError, attachmentError, internalError, rateLimitError, validationError } from "./errors/chat-error.js";
import { GuidedEngine, deriveUserBindingKey } from "./guided/engine.js";
import { createBuiltinMatcher } from "./guided/matcher.js";
import { resolveGuidedStrings } from "./guided/strings.js";
import { validateFlow } from "./guided/validate-flow.js";
import { hasToken, tokenRejectedSignal } from "./signals.js";

/**
 * Entry point of the `sentix-ai/guided` subpath: a chatbot that follows a fixed menu tree and
 * never calls a language model. Everything imported here is deliberately free of the AI SDK and
 * zod at runtime (a test imports this module with both blocked), so a consumer who only wants
 * guided mode does not load them.
 */
export { validateFlow, collectFlowProblems, GuidedFlowError } from "./guided/validate-flow.js";
export { createBuiltinMatcher, normalizeText, type BuiltinMatcherOptions } from "./guided/matcher.js";
export { DEFAULT_GUIDED_STRINGS } from "./guided/strings.js";
export type {
  ActionNode,
  ActionResult,
  AskNode,
  AttachNode,
  EndNode,
  GuidedContext,
  GuidedFile,
  GuidedFlow,
  GuidedNode,
  GuidedOption,
  GuidedServerConfig,
  GuidedStrings,
  HandoffNode,
  ImageCombineOptions,
  IntentCandidate,
  IntentMatch,
  IntentMatcher,
  LocateNode,
  MessageNode,
} from "@sentix-ai/types";

/** Longest user message (estimated tokens) a guided server accepts. Menu answers are short; this
 *  still leaves room for a multi-line "describe the problem" `ask` answer. */
export const GUIDED_MAX_INPUT_TOKENS = 500;
/** Most files one turn may carry before the node's own `maxFiles` is even looked at. */
const MAX_FILES_PER_TURN = 20;
/** Longest accepted `selection.value`; real values are short ids. */
const MAX_SELECTION_LENGTH = 200;
/** Most values accepted in one multi-select `selection.value` array. */
const MAX_SELECTION_COUNT = 100;

/**
 * Whether a request's `selection.value` has the shape the protocol allows: one short string, or an
 * array of short strings (a multi-select answer) of bounded size. Whether the values are actually
 * on offer is the engine's job, not this check's.
 */
function isValidSelectionValue(value: unknown): value is string | string[] {
  if (typeof value === "string") return value.length <= MAX_SELECTION_LENGTH;
  return (
    Array.isArray(value) &&
    value.length <= MAX_SELECTION_COUNT &&
    value.every((v) => typeof v === "string" && v.length <= MAX_SELECTION_LENGTH)
  );
}
/** Default idle lifetime of a conversation's saved state. */
const DEFAULT_CONVERSATION_TTL_SECONDS = 1800;

/** Same shape check `server.ts` uses (`config/validate.ts` cannot be imported here: it pulls in
 *  the AI SDK through the turn pipeline). */
function isStoreInstance(store: GuidedServerConfig["store"]): store is Store {
  return !!store && typeof (store as Store).get === "function" && typeof (store as Store).incr === "function";
}

/**
 * Creates a guided-mode server: the same `{ handler, on, off }` shape as `createSentixServer`,
 * the same endpoints (`POST /chat`, `POST /chat/:turnId/resume`, `POST /chat/rating`,
 * `GET /handshake`), but each turn is answered by walking the consumer's `flow` instead of
 * calling a model. The widget works unchanged against either.
 *
 * What it does around the engine (`guided/engine.ts`) for every turn:
 *  1. checks the message size, then resolves the user with `verifyAuth`, where a `null` answer
 *     means "anonymous visitor" (not an error: a flow node decides whether login is needed);
 *  2. applies the per-session and per-user rate limits (per-IP is applied at the HTTP layer);
 *  3. verifies uploaded files (declared size and real file signature, and that only announced
 *     file parts were sent) and hands them over as `GuidedFile`s;
 *  4. runs the engine and streams its events, numbered and timestamped like the LLM server's.
 *
 * Reading the request body is done by the mounted handler itself, so mount `handler` before any
 * body-parsing middleware (same rule as `createSentixServer`).
 *
 * Errors never leak internals: a failure outside the flow's own callbacks becomes a generic
 * message plus a `console.error` with the details.
 *
 * Disconnects (B7 for guided turns): turns are short, so a turn that has started is finished,
 * but when the client is already gone, an `action` or file handler that has not started yet is
 * skipped. See `GuidedTurnInput.signal`.
 *
 * @param config The flow and its settings.
 * @returns The request handler to mount, plus `on`/`off` for server events (`rating`,
 *   `turnDone`, `guidedStep`).
 * @throws GuidedFlowError when the flow is structurally invalid.
 */
export function createSentixGuidedServer<TAuthUser = unknown>(config: GuidedServerConfig<TAuthUser>): SentixServer<RequestListener> {
  // Fail at startup, with every problem listed, rather than on some user's tenth turn.
  validateFlow(config.flow);
  warnAboutConfig(config);

  const events = new ServerEventBus();
  const store = isStoreInstance(config.store) ? config.store : new TieredStore(config.store);
  // A function is resolved per turn by the engine; the table here is the base it is merged over
  // (and what the few messages that cannot know the user yet, such as an unexpected failure, use).
  const stringsResolver = typeof config.strings === "function" ? config.strings : undefined;
  const strings = resolveGuidedStrings(typeof config.strings === "function" ? undefined : config.strings);
  const ttl = config.conversationTtlSeconds ?? DEFAULT_CONVERSATION_TTL_SECONDS;
  const hasAttachNodes = Object.values(config.flow.nodes).some((node) => node.kind === "attach");

  const engine = new GuidedEngine<TAuthUser>({
    flow: config.flow,
    store,
    strings,
    stringsResolver,
    greetings: config.greetings,
    commands: config.commands,
    legacyMediaFallback: config.legacyMediaFallback,
    describeIssue: config.describeIssue,
    matchIntent: config.matchIntent ?? createBuiltinMatcher(),
    conversationTtlSeconds: ttl,
    onStep: (step) => events.emit("guidedStep", step),
  });

  /** Works out who the caller is. A `null` from `verifyAuth` is an anonymous visitor. */
  async function resolveUser(request: ChatTurnRequest): Promise<TAuthUser | undefined> {
    if (!config.verifyAuth) return undefined;
    const user = await config.verifyAuth(request.token, { conversationId: request.conversationId });
    return user ?? undefined;
  }

  /** Per-session and per-user limits; per-IP lives in the HTTP layer where the address is known. */
  async function enforceRateLimits(request: ChatTurnRequest, authUser: TAuthUser | undefined): Promise<void> {
    const rules = config.gateway?.rateLimits;
    if (rules?.perSession) {
      const count = await store.incr(`rateLimit:session:${request.conversationId}`, rules.perSession.windowSeconds);
      if (count > rules.perSession.limit) {
        throw rateLimitError("session_rate_limit_exceeded", "Too many messages in a short time. Please wait a moment.");
      }
    }
    if (rules?.perUser && authUser !== undefined) {
      const count = await store.incr(`rateLimit:user:${deriveUserBindingKey(authUser)}`, rules.perUser.windowSeconds);
      if (count > rules.perUser.limit) {
        throw rateLimitError("user_rate_limit_exceeded", "Too many messages in a short time. Please wait a moment.");
      }
    }
  }

  /**
   * Checks the files of a turn and converts them. Only the file parts the request metadata
   * announced are accepted: an extra part is refused outright rather than ignored, because a
   * well-behaved client never sends one.
   */
  async function collectFiles(request: ChatTurnRequest, attachmentFiles?: Map<string, AttachmentInput>): Promise<GuidedFile[] | undefined> {
    const announced = request.attachments ?? [];
    const received = attachmentFiles ?? new Map<string, AttachmentInput>();
    if (announced.length === 0 && received.size === 0) return undefined;

    if (!hasAttachNodes) throw attachmentError("attachments_not_accepted", "This chat does not accept files.");
    if (announced.length > MAX_FILES_PER_TURN) throw attachmentError("too_many_files", "Too many files were sent at once.");
    const announcedIds = new Set(announced.map((metadata) => metadata.id));
    for (const partName of received.keys()) {
      if (!announcedIds.has(partName)) throw attachmentError("unexpected_file_part", "The upload contained a file that was not announced.");
    }

    const verification = await verifyAttachments(announced, received, undefined);
    if (!verification.ok) throw attachmentError("attachment_verification_failed", verification.reason ?? "A file failed verification.");

    return announced.map((metadata) => {
      const input = received.get(metadata.id) as AttachmentInput; // presence checked by verifyAttachments
      return { filename: input.filename, mimeType: input.mimeType, size: input.size, data: input.data };
    });
  }

  const runTurn = async (
    request: ChatTurnRequest,
    emitMessage: (message: ChatStreamMessage) => void,
    signal: AbortSignal,
    attachmentFiles?: Map<string, AttachmentInput>,
  ): Promise<void> => {
    const startedAt = Date.now();
    // 30-day expiry (S7): the counter only orders the events of one conversation's turns, so a
    // conversation idle for a month can safely start counting again.
    const turnSequence = await store.incr(`turnSequence:${request.conversationId}`, 30 * 24 * 60 * 60);
    // A holder object (not a plain `let`) because it is assigned inside the `emitEvent` closure.
    const outcome: { error?: { category: string; code: string; message: string } } = {};

    const emitEvent = (event: ChatEvent): void => {
      if (event.type === "error") outcome.error = event.error;
      emitMessage({ conversationId: request.conversationId, turnId: request.turnId, turnSequence, timestamp: new Date().toISOString(), event });
    };

    // Everything before the engine can fail with a typed error; the engine itself never throws
    // and always emits its own `done`.
    let engineStarted = false;
    try {
      const message = request.message;
      if (message.source === "user" && estimateTokens(message.content) > GUIDED_MAX_INPUT_TOKENS) {
        throw validationError("input_too_long", "That message is too long. Please shorten it.");
      }
      const selection = message.selection;
      if (selection !== undefined && (typeof selection !== "object" || selection === null || !isValidSelectionValue(selection.value))) {
        throw validationError("invalid_selection", "The selected option was not understood.");
      }

      const authUser = await resolveUser(request);
      // A token the client presented but `verifyAuth` did not accept: tell the page it is signed out.
      if (config.verifyAuth && authUser === undefined && hasToken(request.token)) emitEvent(tokenRejectedSignal());
      await enforceRateLimits(request, authUser);
      const files = await collectFiles(request, attachmentFiles);

      engineStarted = true;
      await engine.handleTurn(
        {
          conversationId: request.conversationId,
          turnId: request.turnId,
          text: message.content,
          selectionValue: selection?.value,
          // Only a well-formed place is handed on; anything else counts as "no location shared",
          // which a `locate` node then refuses with its normal "ask again".
          ...(isLocationAnswer(message.location) ? { location: message.location } : {}),
          authUser,
          locale: request.locale,
          uiKinds: request.uiKinds,
          files,
          signal,
        },
        emitEvent,
      );
    } catch (caught) {
      // The engine never throws by contract and emits its own `done`; if it somehow did, do not
      // add a second `done` on top of whatever it already sent.
      if (engineStarted) throw caught;
      emitEvent({ type: "error", error: toSafeChatError(caught, strings.actionFailed) });
      emitEvent({ type: "done", turnId: request.turnId });
    }

    events.emit("turnDone", {
      conversationId: request.conversationId,
      turnId: request.turnId,
      durationMs: Date.now() - startedAt,
      outcome: outcome.error ? "error" : "success",
      ...(outcome.error ? { error: { category: outcome.error.category, code: outcome.error.code, message: outcome.error.message } } : {}),
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      llmCallCount: 0,
      toolCallCount: 0,
    });
  };

  /**
   * Resume applies the same ownership rule as a turn: a resume request is answered only if the
   * caller is the user the conversation is bound to (or the conversation is anonymous). The
   * guided engine keeps the owner inside its own conversation state, so this is the check
   * `handleResumeRequest` is given in place of its default `owner:` record rule.
   */
  const mayResume = async (conversationId: string, user: unknown): Promise<boolean> => {
    const bound = await engine.getBoundUser(conversationId);
    if (bound === null) return true; // anonymous conversation: anyone holding the turn id may resume
    return deriveUserBindingKey(user) === bound;
  };

  const getHandshakeInfo = (): HandshakeInfo => ({
    version: SENTIX_VERSION,
    maxUserInputTokens: GUIDED_MAX_INPUT_TOKENS,
    maxResponseTokens: 0, // not applicable: there is no model response to cap
    turnBudgetMs: 30_000,
    maxAttachmentRequestBytes: config.gateway?.maxAttachmentRequestBytes ?? DEFAULT_MAX_MULTIPART_BODY_BYTES,
    attachmentsEnabled: hasAttachNodes,
    moderationEnabled: false,
    topicScopeConfigured: false,
    serverHeldHistory: false,
  });

  const handler = createMountedHandler<TAuthUser>({
    security: config.security,
    perIpRateLimit: config.gateway?.rateLimits?.perIp,
    maxAttachmentRequestBytes: config.gateway?.maxAttachmentRequestBytes,
    store,
    runTurn,
    handleResume: (request) => handleResumeRequest(store, config.verifyAuth, request, mayResume),
    authorizeCancel: createCancelAuthorizer(store, config.verifyAuth, mayResume),
    handleRating: async (request) => {
      await authorizeRating(store, config.verifyAuth, request, mayResume);
      const { token: _token, ...submission } = request;
      await handleRating(undefined, events, submission);
    },
    wrapEmitForResume: (conversationId, emitMessage) => wrapEmitWithResumeRecording(store, conversationId, emitMessage),
    getHandshakeInfo,
    abortOnDisconnect: true,
  });

  // The WhatsApp webhook is its own listener on its own fixed path, dispatched by path exactly as
  // `createSentixServer` does. It runs the same `runTurn` as the web handler, so a flow behaves
  // the same on both. "cancel" is sent to the engine as "menu", its own way out of a question.
  const whatsappHandler = config.whatsapp
    ? createWhatsAppHandler({ whatsapp: config.whatsapp, store, events, runTurn, cancelText: "menu" })
    : undefined;
  const combined: RequestListener = whatsappHandler
    ? (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://internal").pathname;
        (pathname === WHATSAPP_WEBHOOK_PATH ? whatsappHandler : handler)(req, res);
      }
    : handler;

  return { handler: combined, on: events.on.bind(events), off: events.off.bind(events) };
}

/**
 * Turns anything thrown before the engine ran into a protocol error. Our own typed errors keep
 * their authored message; anything else (a throwing `verifyAuth`, a store failure) becomes a
 * generic message so internal details never reach the user, with the detail logged.
 */
function toSafeChatError(caught: unknown, genericMessage: string) {
  if (caught instanceof ChatRuntimeError) return caught.chatError;
  console.error("[sentix] guided turn failed before reaching the flow:", caught);
  return internalError("guided_internal", genericMessage).chatError;
}

/** Startup hints in the same spirit as `config/validate.ts`: print, never throw. */
function warnAboutConfig<TAuthUser>(config: GuidedServerConfig<TAuthUser>): void {
  const needsLogin = Object.values(config.flow.nodes).some((node) => node.requiresAuth);
  if (needsLogin && !config.verifyAuth) {
    console.error(
      "[sentix] Some guided nodes set requiresAuth but no verifyAuth is configured, so every visitor " +
        "is anonymous and those nodes will always show the login prompt.",
    );
  }
  // The same two checks `createSentixServer` makes (`config/validate.ts` cannot be imported here).
  if (config.whatsapp && !config.whatsapp.appSecret) {
    console.error("[sentix] whatsapp is configured but whatsapp.appSecret is missing: webhook signature verification cannot work without it.");
  }
  if (config.whatsapp && !config.whatsapp.verifyToken) {
    console.error("[sentix] whatsapp is configured but whatsapp.verifyToken is missing: Meta's webhook subscription check will always fail.");
  }
  if (!config.security?.allowedOrigins && process.env.NODE_ENV === "production") {
    console.error(
      "[sentix] security.allowedOrigins is unset with NODE_ENV=production. This fails closed: no " +
        'browser origin can reach the server. Set it to an array of origins, or "*" for a public deployment.',
    );
  }
  if (!isStoreInstance(config.store)) {
    console.warn(
      "[sentix] Guided mode is using the bundled local Store. Conversation state then lives on this " +
        "one machine; with several server processes, pass a shared Store (for example Redis-backed).",
    );
  }
}
