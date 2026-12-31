import type { RequestListener } from "node:http";
import type { HandshakeInfo } from "@sentix-ai/protocol";
import type { SentixServer, SentixServerConfig } from "@sentix-ai/types";
import { validateStartupConfig, isStoreInstance } from "./config/validate.js";
import { TieredStore } from "./store/tiered-store.js";
import { DefaultExecutionGateway } from "./gateway/execution-gateway.js";
import { runTurnPipeline, DEFAULT_MAX_RESPONSE_TOKENS, DEFAULT_MAX_USER_INPUT_TOKENS, DEFAULT_TURN_BUDGET_MS } from "./turn/turn-pipeline.js";
import { createCancelAuthorizer, handleResumeRequest, wrapEmitWithResumeRecording } from "./turn/resume.js";
import { authorizeRating, handleRating } from "./rating/rating.js";
import { createMountedHandler, DEFAULT_MAX_MULTIPART_BODY_BYTES } from "./hosting/mounted-adapter.js";
import { createWhatsAppHandler, WHATSAPP_WEBHOOK_PATH } from "./hosting/whatsapp-adapter.js";
import { generateEphemeralSecret } from "./transcript/sign.js";
import { isModerationEnabled } from "./guardrails/moderation.js";
import { ServerEventBus } from "./server-event-bus.js";
import { SENTIX_VERSION } from "./version.js";

/**
 * Builds the whole backend: startup validation, the `Store`/`ExecutionGateway` (framework-owned,
 * always constructed), the optional `StorageAdaptor` (only when the customer configured one —
 * see `config/validate.ts`'s doc comment on the client-held vs. server-held fork), the Mounted
 * hosting adapter's Web-channel `http.RequestListener`, and — when `config.whatsapp` is set —
 * the WhatsApp channel's own webhook routes composed alongside it. Returns a `SentixServer`:
 * the handler to mount into the customer's own server, plus the `on`/`off` server-event surface.
 *
 * Scope note (see the approved plan): no Standalone hosting *inside this function* — that's
 * `standalone/bootstrap.ts`'s own entrypoint, which calls this same function. Scanned/image-PDF
 * page rendering and the WhatsApp adapter's session-window/template-message enforcement are
 * still explicitly deferred, tracked in the design doc's Phase 4 line. `ui` event
 * emission, real multipart attachment upload (`processAttachment` auto-registration included),
 * Standalone hosting, the WhatsApp channel adapter, content-moderation enforcement
 * (`guardrails/moderation.ts`, reusing `config.ai.model` itself as the classifier), and
 * attachment security verification + the `requestOriginalAttachment` round trip
 * (`guardrails/attachment-security.ts`) all landed in later follow-up passes — see that same
 * Phase 4 line for the changelog pointers.
 */
export function createSentixServer<TAuthUser = unknown>(
  config: SentixServerConfig<TAuthUser>,
): SentixServer<RequestListener> {
  validateStartupConfig(config as SentixServerConfig);

  const events = new ServerEventBus();

  const store = isStoreInstance(config.store) ? config.store : new TieredStore(config.store);

  const signingSecret = config.security?.transcriptSigningSecret ?? generateEphemeralSecret();

  const gateway = new DefaultExecutionGateway<TAuthUser>(config.gateway ?? {}, store, events);

  const runTurn = (
    request: Parameters<typeof runTurnPipeline<TAuthUser>>[1],
    emitMessage: Parameters<typeof runTurnPipeline<TAuthUser>>[2],
    signal: AbortSignal,
    attachmentFiles?: Parameters<typeof runTurnPipeline<TAuthUser>>[4],
  ) =>
    runTurnPipeline(
      {
        tools: config.tools,
        verifyAuth: config.verifyAuth,
        suggestTools: config.suggestTools,
        store,
        storageAdaptor: config.storageAdaptor,
        processAttachment: config.processAttachment,
        gateway,
        events,
        model: config.ai.model,
        temperature: config.ai.temperature,
        systemPrompt: config.systemPrompt,
        gatewayConfig: config.gateway ?? {},
        guardrails: config.guardrails ?? {},
        signingSecret,
      },
      request,
      emitMessage,
      signal,
      attachmentFiles,
    );

  // Reads only the static parts of `config` — the resolved-per-turn function forms of
  // `systemPrompt`/`ai.model` (`TurnResolutionContext`) don't affect any of these limits/flags,
  // so there's nothing here that needs to vary by caller the way a turn's own prompt/model can.
  const getHandshakeInfo = (): HandshakeInfo => ({
    version: SENTIX_VERSION,
    maxUserInputTokens: config.guardrails?.executionLimits?.maxUserInputTokens ?? DEFAULT_MAX_USER_INPUT_TOKENS,
    maxResponseTokens: config.guardrails?.executionLimits?.maxResponseTokens ?? DEFAULT_MAX_RESPONSE_TOKENS,
    turnBudgetMs: config.gateway?.timeouts?.turnBudgetMs ?? DEFAULT_TURN_BUDGET_MS,
    maxAttachmentRequestBytes: config.gateway?.maxAttachmentRequestBytes ?? DEFAULT_MAX_MULTIPART_BODY_BYTES,
    attachmentsEnabled: !!config.processAttachment,
    moderationEnabled: isModerationEnabled(config.guardrails?.moderation?.categories),
    topicScopeConfigured: !!config.guardrails?.topicScope,
    serverHeldHistory: !!config.storageAdaptor,
  });

  const mountedHandler = createMountedHandler<TAuthUser>({
    security: config.security,
    perIpRateLimit: config.gateway?.rateLimits?.perIp,
    maxAttachmentRequestBytes: config.gateway?.maxAttachmentRequestBytes,
    store,
    runTurn,
    handleResume: (request) => handleResumeRequest(store, config.verifyAuth, request),
    authorizeCancel: createCancelAuthorizer(store, config.verifyAuth),
    handleRating: async (request) => {
      await authorizeRating(store, config.verifyAuth, request);
      // The token only proved ownership above; it is not stored and not put in the event.
      const { token: _token, ...submission } = request;
      await handleRating(config.storageAdaptor, events, submission);
    },
    wrapEmitForResume: (conversationId, emitMessage) => wrapEmitWithResumeRecording(store, conversationId, emitMessage),
    getHandshakeInfo,
  });

  // Composed by path, not merged into mounted-adapter.ts's own router — the two channels
  // already diverge completely on transport/security mechanism (browser CORS vs. Meta webhook
  // signatures), so keeping them as two independent RequestListeners dispatched by a fixed path
  // prefix is simpler than teaching one router about both. WHATSAPP_WEBHOOK_PATH is exact, not a
  // prefix — no sub-paths exist under it.
  const whatsappHandler = config.whatsapp
    ? createWhatsAppHandler({ whatsapp: config.whatsapp, store, events, runTurn })
    : undefined;

  const handler: RequestListener = whatsappHandler
    ? (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://internal").pathname;
        (pathname === WHATSAPP_WEBHOOK_PATH ? whatsappHandler : mountedHandler)(req, res);
      }
    : mountedHandler;

  return {
    handler,
    on: events.on.bind(events),
    off: events.off.bind(events),
  };
}
