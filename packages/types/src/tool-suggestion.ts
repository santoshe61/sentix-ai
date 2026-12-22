import type { ConversationId, TurnId } from "@sentix-ai/protocol";

/**
 * Optional. If configured, runs first — before `verifyAuth`, before rate limiting, before the
 * Agent Runtime invokes the model at all. Deliberately the earliest thing the framework does
 * with an incoming turn, so a customer's own suggestion logic gets full visibility into the
 * raw request before the framework commits to anything else.
 *
 * Note what this ordering does *not* do yet: `ToolSuggestion` has no field to actually skip
 * `verifyAuth` or rate limiting — running first only grants early visibility, not control
 * over later pipeline steps. `verifyAuth` and `Policy.rateLimit` always still run exactly as
 * configured, regardless of what this hook returns. If a real use case needs this hook to be
 * able to *skip* a later step (not just see the request before it), that's a distinct,
 * security-relevant control surface to design deliberately, not an implied side effect of
 * moving it earlier.
 *
 * Because this runs ahead of `verifyAuth`, its context only carries the raw, unverified
 * `token` — there is no resolved `authUser` yet at this point in the turn (see
 * {@link ToolSuggestionContext}). A suggestion implementation that needs a verified identity
 * has to verify the token itself; it cannot rely on the framework having done so already.
 *
 * Framework defines the hook shape; the customer supplies the behavior (keyword matching,
 * embedding similarity, an existing classifier they already run, hard-coded rules — whatever
 * fits their domain). The framework itself carries none of that matching logic — this exists
 * so a deployment with a large tool registry can keep each turn's system prompt small without
 * the framework having to pick and bundle one matching technique for every customer.
 *
 * Named "suggest", not "select": the framework does not treat the result as a hard filter it
 * must obey. Returning `null`, or leaving this unconfigured, means "no opinion" — every
 * registered tool stays available, no extra workflow text, and the rest of the turn pipeline
 * (`verifyAuth`, rate limiting, Agent Runtime) proceeds exactly as if this hook didn't exist.
 * This callback only ever narrows/enriches; it's never required for the framework to work.
 *
 * **Fails open, not closed, on error or timeout** — the opposite failure direction from
 * `verifyAuth`. For auth, failing safe means denying access. Here, failing safe means the
 * turn proceeds normally (full tool registry, no extra prompt, `verifyAuth`/rate limiting run
 * as usual) rather than the bot going silent because a customer's suggestion logic threw.
 */
export type SuggestTools = (
  message: string,
  context: ToolSuggestionContext,
) => Promise<ToolSuggestion | null>;

/**
 * Turn context handed to {@link SuggestTools}. Deliberately does not include `authUser`:
 * this hook runs before `verifyAuth` does, so no verified identity exists yet — only the raw,
 * unverified `token`, exactly as the widget attached it via `chatbot.setAuth()`.
 */
export interface ToolSuggestionContext {
  conversationId: ConversationId;
  turnId: TurnId;
  token?: unknown;
}

/** What a {@link SuggestTools} implementation returns for one turn. */
export interface ToolSuggestion {
  /**
   * Names of registered tools to offer the model this turn — references into the existing
   * tool registry by `ToolDefinition.name`, not reconstructed definitions. Omit (or return
   * `null` from the callback entirely) to leave the full registry available.
   *
   * A tool with `ToolDefinition.alwaysInclude: true` stays available regardless of whether
   * it's named here — an escape hatch so a gap in a customer's suggestion logic can't
   * accidentally hide something like a login tool.
   */
  tools?: string[];
  /**
   * Free-text guidance folded into this turn's system prompt only, never persisted beyond
   * it. Same trust tier as `systemPrompt` / `ToolDefinition.instructions` (developer/business
   * policy — see the design doc → "## Trust model"), not user-controlled.
   *
   * Unlike per-tool `instructions` (which is static, written once per tool in isolation),
   * this runs with full turn context and can synthesize guidance across multiple tools at
   * once — e.g. call-order hints, or noting that a field will be resolved internally rather
   * than asked of the user. The two are complementary: `instructions` is the always-on
   * default for a tool, `workflowPrompt` is this turn's dynamic addition on top of it.
   */
  workflowPrompt?: string;
}
