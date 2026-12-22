export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
}

/**
 * Thresholds for the Execution/Security Gateway — the mechanism itself (auth gate,
 * idempotency, cancellation, input/output validation) is framework-owned, not configurable;
 * only these numbers are. No "tenant" level: this architecture has no tenant concept
 * (self-hosted, one deployment per customer).
 */
export interface GatewayConfig {
  rateLimits?: {
    perIp?: RateLimitRule;
    perSession?: RateLimitRule;
    perUser?: RateLimitRule;
    perEndpoint?: RateLimitRule;
    perTool?: Record<string, RateLimitRule>;
  };
  costLimits?: {
    maxLlmCostPerTurn?: number;
  };
  /** Several levels, not one number. */
  timeouts?: {
    requestMs?: number;
    llmCallMs?: number;
    toolMs?: number;
    turnBudgetMs?: number;
    /** Applied to the auto-registered `processAttachment` tool specifically (via
     *  `ToolDefinition.timeoutMs`) instead of the shared `toolMs`, when set. */
    attachmentProcessingMs?: number;
  };
  /**
   * Hard ceiling on a multipart `/chat` request's total body size (JSON turn request + every
   * attached file combined), enforced while reading the request — never buffered past this
   * point (the design doc → "## Attachments": "must not require buffering an
   * arbitrarily large upload fully into memory"). Defaults to 25MB
   * (`apps/api/src/hosting/mounted-adapter.ts`'s `DEFAULT_MAX_MULTIPART_BODY_BYTES`) when unset.
   * Independent of the widget's own client-side `AttachmentsFeatureConfig.maxSizeMB` — that's a
   * UX guardrail, trivially bypassed by anyone not using the widget's own upload control; this
   * is the backend's own defense-in-depth bound.
   */
  maxAttachmentRequestBytes?: number;
}
