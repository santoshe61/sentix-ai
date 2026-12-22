import type { AttachmentInput } from "./attachments.js";

/**
 * Four kinds, split because they don't share the same tradeoffs. Execution limits are safe
 * defaults for everyone; moderation categories can't be one-size-fits-all (a firearms
 * retailer's normal conversation trips generic strict categories that should stay strict for
 * a general support bot), so every category is independently configurable. No custom
 * moderation callback yet — the shape below leaves room for one later without a breaking
 * change, but it isn't built until a real use case demands it. `attachmentSecurity` is its own
 * group rather than folded into `moderation` — it's about whether an attachment's *bytes* are
 * what they claim to be / safe to hand to a tool at all, an entirely different check from
 * classifying text content. `topicScope` is its own flat field rather than a fifth nested
 * group — see its own doc comment for why a single string needs no wrapper object.
 */
export interface GuardrailsConfig {
  executionLimits?: {
    maxToolCallIterations?: number;
    /** Caps one generation call's output length via the AI SDK's own `maxOutputTokens` — see
     *  `apps/api/src/agent-runtime/run-turn.ts`. A hard cutoff, not a length hint: generation
     *  stops the instant this is hit, mid-word if that's where it lands, so set this generously
     *  enough for a real answer (especially a structured one — a markdown table or list burns
     *  tokens much faster than plain prose) to actually finish, not just "enough for a short
     *  reply." Defaults to 4096 when unset (`turn-pipeline.ts`'s `DEFAULT_MAX_RESPONSE_TOKENS`). */
    maxResponseTokens?: number;
    /**
     * Rejects a user-authored turn before it ever reaches the model if the end user's own
     * message estimates over this many tokens — the input-side counterpart to
     * `maxResponseTokens` above, same unit, same shape. "Tokens" here means
     * `@sentix-ai/protocol`'s `estimateTokens` (`Math.ceil(text.length / 4)`), a minimal
     * zero-dependency approximation, not real model tokenization — close enough to stop
     * pathological input (pasting thousands of lines) without needing a per-provider
     * tokenizer dependency. Defaults to 2000 when unset
     * (`turn-pipeline.ts`'s `DEFAULT_MAX_USER_INPUT_TOKENS`). Never applied to a
     * `programmatic`-sourced message (`sendMessage(msg, true)`) — that's developer/business
     * policy tier per the design doc → "## Trust model", not end-user input.
     */
    maxUserInputTokens?: number;
  };
  moderation?: {
    categories?: Record<string, "strict" | "moderate" | "off">;
  };
  /**
   * A short, plain-language description of what this bot is for (e.g. "a hair salon's
   * appointment booking and customer support assistant") — injected into every turn's system
   * prompt as a "stay within this, politely decline and redirect anything else" instruction
   * (`apps/api/src/agent-runtime/system-prompt.ts`'s `buildSystemPrompt`). Unrelated to
   * `requiresAuth`/authorization "scopes" — the design doc's "no scopes system"
   * decision is about permissions, not topical restriction; this field only narrows what the
   * bot will talk about.
   *
   * **Prompt-only, deliberately** — no LLM-classifier backstop in this pass, so it costs
   * nothing extra (no additional model call, no added latency), but it's bypassable the same
   * way any pure-instruction defense is: a determined prompt-injection attempt can sometimes
   * talk the model past it. Stated plainly, not oversold — same honest-limitation pattern this
   * file already applies to moderation's fail-open behavior.
   */
  topicScope?: string;
  attachmentSecurity?: {
    /**
     * Independently verifies an incoming attachment's actual bytes against what the widget
     * *claimed* about it (declared `mimeType` vs. real magic-byte signature, declared `size` vs.
     * actual byte length) — never trusts client-declared metadata as fact, same "trust boundary"
     * `AttachmentMetadata.mimeType`'s own doc comment already draws for `processAttachment`. On
     * by default (`apps/api/src/guardrails/attachment-security.ts`'s zero-dependency check,
     * covering the handful of common formats it recognizes — JPEG, PNG, WebP, GIF, PDF; any
     * other type isn't magic-byte-checked, only its declared size is). A mismatch rejects the
     * whole turn (`"attachment"`-category `ChatError`, telling the user to re-upload) — this is
     * treated as a strong signal of corruption or a tampered/non-standard client, not something
     * to just log and continue past. Set `false` to disable (e.g. a deployment whose own client
     * isn't this widget and doesn't produce metadata this check can rely on).
     */
    verifyIntegrity?: boolean;
    /**
     * Real malware/virus scanning — deliberately a customer-supplied hook, not something this
     * framework builds or bundles itself (a real scanner is a genuine external dependency,
     * against `CLAUDE.md`'s "almost no external dependencies"; a customer wires in whatever they
     * already run — ClamAV, a cloud AV API, ...). Called once per attachment, after the
     * built-in `verifyIntegrity` check passes. Same rejection path as a failed integrity check
     * when `clean` is `false`: the whole turn is rejected with an `"attachment"`-category
     * `ChatError`, before the file ever reaches the Agent Runtime or `processAttachment`.
     * Absent by default — no scanning happens unless a customer configures this.
     */
    scanAttachment?: (input: AttachmentInput) => Promise<{ clean: boolean; reason?: string }>;
  };
}
