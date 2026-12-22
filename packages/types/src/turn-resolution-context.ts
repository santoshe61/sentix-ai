import type { ConversationId, TurnId } from "@sentix-ai/protocol";

/**
 * Handed to a function-form `ChatbotServerConfig.systemPrompt` or `AiConfig.model` — resolved
 * once per turn, immediately after `verifyAuth` runs (`apps/api/src/turn/turn-pipeline.ts`), so
 * `authUser` is already the verified snapshot, not just the raw token `ToolSuggestionContext` is
 * limited to (that hook runs earlier, before `verifyAuth` exists at all — see its own doc
 * comment on `tool-suggestion.ts`).
 *
 * Exists specifically for a *customer* deployment that is itself multi-tenant — a self-hosted
 * SaaS serving many of its own sub-customers from one process needs its prompt/model to vary per
 * turn based on who's calling, e.g. a different system-prompt greeting or a different LLM
 * provider/API key per sub-customer's own billing arrangement. Without this, the only way to
 * express that was running a separate `createChatbotServer()` instance per sub-customer; this
 * context lets `systemPrompt`/`ai.model` react to `authUser` directly within one instance
 * instead, same as a tool's own `execute()` already can via `ToolExecutionContext`.
 */
export interface TurnResolutionContext<TAuthUser = unknown> {
  conversationId: ConversationId;
  turnId: TurnId;
  token?: unknown;
  authUser?: TAuthUser;
  locale?: string;
}
