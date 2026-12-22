import type { LanguageModelUsage } from "ai";
import type { TokenUsage } from "@sentix-ai/types";

/**
 * The Vercel AI SDK types every usage field `number | undefined` — a provider that didn't
 * report a given figure at all, not "zero of it" (`LanguageModelUsage`'s own doc comments). This
 * coerces to `0` for `ServerEventMap.llmCall`'s payload (`packages/types/src/server-events.ts`),
 * since a billing/metrics listener needs a number to sum on every event, not a value it has to
 * null-check each time. Shared by both real LLM call sites in this app —
 * `agent-runtime/run-turn.ts`'s main generation call and `guardrails/moderation.ts`'s classifier
 * call — so the same normalization applies to both `llmCall` purposes.
 */
export function normalizeUsage(usage: LanguageModelUsage): TokenUsage {
  return {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    totalTokens: usage.totalTokens ?? 0,
  };
}
