/**
 * A minimal, zero-dependency approximation of how many tokens a piece of text would cost a
 * real model tokenizer — deliberately not a real tokenizer (that would mean a per-provider
 * dependency, against `CLAUDE.md`'s "almost no external dependencies" rule, and a different
 * one per model family besides). `Math.ceil(text.length / 4)` is the same rough
 * characters-per-token ratio most providers themselves quote as a ballpark for English text.
 *
 * Shared between `apps/api` (enforcing `GuardrailsConfig.executionLimits.maxUserInputTokens`)
 * and `apps/ui` (the composer's own live token counter) so both sides always agree on the same
 * estimate — if each app implemented its own approximation, the widget could show "you're
 * fine" for a message the backend then rejects. Deliberately generic, not attachment-specific,
 * so it's reusable later for estimating uploaded/attachment text too, without building that
 * now — nothing currently requires it.
 *
 * @param text The text to estimate.
 * @returns An approximate token count. Never exact — do not treat this as real tokenization.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
