import type { ChatbotServerConfig, Store } from "@sentix-ai/types";
import { DEFAULT_MODERATION_CATEGORIES, isModerationEnabled } from "../guardrails/moderation.js";
import {
  DEFAULT_MAX_RESPONSE_TOKENS,
  DEFAULT_MAX_USER_INPUT_TOKENS,
  DEFAULT_TURN_BUDGET_MS,
} from "../turn/turn-pipeline.js";

/** Duck-types a customer-supplied `Store` instance apart from `TieredStoreOptions`/`undefined`
 *  — both of the latter mean "use the bundled default," which is the thing several of these
 *  checks care about (a default is always local-disk/single-instance; a customer-supplied
 *  `Store` might be shared). */
export function isStoreInstance(store: ChatbotServerConfig["store"]): store is Store {
  return !!store && typeof (store as Store).get === "function" && typeof (store as Store).incr === "function";
}

/**
 * The startup console.error/warn/info triage the design doc → "## Startup-time
 * configuration validation" describes: no logging framework, no throwing — just printing to
 * `console.error`/`warn`/`info` by severity so a silently-fail-closed or silently-degraded
 * config isn't silently anything. Called once from `server.ts` right after the config is
 * resolved, before anything else runs.
 */
export function validateStartupConfig(config: ChatbotServerConfig): void {
  // --- console.error: config that silently fails closed / is dead on arrival -------------
  const requiresAuthWithoutVerifyAuth = config.tools.some((tool) => tool.requiresAuth) && !config.verifyAuth;
  if (requiresAuthWithoutVerifyAuth) {
    console.error(
      "[chatbot] One or more tools declare requiresAuth: true, but no verifyAuth is configured. " +
        "Every call to those tools will be rejected — requiresAuth means \"needs a successfully " +
        "authenticated principal,\" which is unreachable with no verifyAuth configured at all.",
    );
  }

  const localDev = process.env.NODE_ENV !== "production";
  if (!config.security?.allowedOrigins && !localDev) {
    console.error(
      "[chatbot] security.allowedOrigins is unset outside local development (NODE_ENV=production). " +
        "This fails closed: no browser origin will be allowed to reach the Web transport. Set " +
        'allowedOrigins explicitly (an array of origins, or "*" for an intentionally public deployment).',
    );
  }

  if (config.whatsapp && !config.whatsapp.appSecret) {
    console.error("[chatbot] whatsapp is configured but whatsapp.appSecret is missing — webhook signature verification cannot work without it.");
  }

  if (config.whatsapp && !config.whatsapp.verifyToken) {
    console.error(
      "[chatbot] whatsapp is configured but whatsapp.verifyToken is missing — Meta's webhook subscription " +
        "handshake (GET with hub.verify_token) will always fail without it, so the webhook can never be subscribed at all.",
    );
  }

  // --- console.warn: works, but a weaker guarantee than it looks like ---------------------
  const usingDefaultStore = !isStoreInstance(config.store);
  if (usingDefaultStore && config.gateway?.rateLimits) {
    console.warn(
      "[chatbot] gateway.rateLimits is configured, but no shared Store instance was provided — " +
        "the bundled default Store is local-disk/single-instance, so these limits are enforced " +
        "per-instance only. Fine for a single replica; silently weaker than it looks on a " +
        "multi-instance deployment. See the design doc → \"## Multi-instance deployment\".",
    );
  }

  const disabledModerationCategories = Object.entries(config.guardrails?.moderation?.categories ?? {}).filter(
    ([, level]) => level === "off",
  );
  if (disabledModerationCategories.length > 0) {
    console.warn(
      `[chatbot] Content-moderation categories explicitly disabled: ${disabledModerationCategories.map(([name]) => name).join(", ")}. Confirm this is intentional.`,
    );
  }

  if (config.security?.allowedOrigins === "*") {
    console.warn('[chatbot] security.allowedOrigins is "*" — every browser origin can call the Web transport. Confirm this is an intentionally public/no-auth deployment.');
  }

  if (config.whatsapp && !config.storageAdaptor) {
    console.warn(
      "[chatbot] whatsapp is configured but no storageAdaptor is set. Client-held history (the Web " +
        "channel's normal fallback) has no equivalent over a WhatsApp webhook — there is no client to " +
        "resend a signed transcript — so every inbound WhatsApp message will be treated as a fresh, " +
        "historyless turn. Configure a storageAdaptor for WhatsApp conversations to have any memory " +
        "across turns.",
    );
  }

  // --- console.info: a default worth naming, not a problem --------------------------------
  if (usingDefaultStore) {
    console.info("[chatbot] No Store configured — using the bundled default (in-memory, overflowing to node:sqlite at .chatbot/store.sqlite).");
  }
  if (!config.storageAdaptor) {
    console.info("[chatbot] No storageAdaptor configured — conversation history is client-held (widget resends transcriptSoFar each turn, signed by this server). See the design doc → \"## Decision: who holds conversation history\".");
  }
  if (isModerationEnabled(config.guardrails?.moderation?.categories)) {
    console.info(
      "[chatbot] Content moderation is on by default (categories: " +
        `${Object.keys(DEFAULT_MODERATION_CATEGORIES).join(", ")}, each at "moderate" unless overridden) — ` +
        "every user message and assistant text segment goes through an extra classification call using your " +
        "configured model (guardrails/moderation.ts). Disable per-category via guardrails.moderation.categories, " +
        'or set every category to "off" to disable entirely.',
    );
  }
  if (config.guardrails?.attachmentSecurity?.verifyIntegrity !== false) {
    console.info(
      "[chatbot] Attachment integrity verification is on by default — every incoming attachment's declared " +
        "size/type is checked against its actual bytes before the turn is accepted (guardrails/attachment-security.ts). " +
        "Set guardrails.attachmentSecurity.verifyIntegrity to false to disable. No malware/virus scanning runs unless " +
        "guardrails.attachmentSecurity.scanAttachment is configured — none is by default.",
    );
  }

  if (!config.security?.transcriptSigningSecret) {
    console.info(
      "[chatbot] No security.transcriptSigningSecret configured — a random ephemeral one was generated for this process. " +
        "Fine for a single instance; a multi-instance deployment must set this explicitly or transcript " +
        "signature verification will fail whenever a request lands on a different instance than the one that signed it.",
    );
  }

  if (config.guardrails?.executionLimits?.maxResponseTokens === undefined) {
    console.info(`[chatbot] No guardrails.executionLimits.maxResponseTokens configured — defaulting to ${DEFAULT_MAX_RESPONSE_TOKENS} output tokens per model call.`);
  }
  if (config.guardrails?.executionLimits?.maxUserInputTokens === undefined) {
    console.info(
      `[chatbot] No guardrails.executionLimits.maxUserInputTokens configured — defaulting to ${DEFAULT_MAX_USER_INPUT_TOKENS} estimated ` +
        "tokens (an approximation, see @sentix-ai/protocol's estimateTokens) for a user-authored message.",
    );
  }
  if (config.gateway?.timeouts?.turnBudgetMs === undefined) {
    console.info(`[chatbot] No gateway.timeouts.turnBudgetMs configured — defaulting to ${DEFAULT_TURN_BUDGET_MS}ms for the whole turn's wall-clock budget.`);
  }
  if (config.guardrails?.topicScope) {
    console.info(
      "[chatbot] guardrails.topicScope is configured — a system-prompt instruction only, no classifier backstop in this pass. " +
        "It can still be talked past by a determined prompt-injection attempt; treat it as a UX/on-brand nudge, not a hard guarantee.",
    );
  }
}
