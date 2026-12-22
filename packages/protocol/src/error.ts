/**
 * Semi-closed on purpose — one of the few places an open/extensible shape is wrong.
 * Client error-handling needs to branch on a known set. `disconnect` is deliberately absent:
 * a dropped stream is transport lifecycle, not an application error (see envelope.ts DoneEvent
 * and the resume operation in resume.ts) — clients must not infer success from error's absence,
 * only `done` means a turn completed.
 *
 * `"moderation"` (input/output content-moderation block, `apps/api/src/guardrails/moderation.ts`)
 * is its own category rather than folded into `"validation"` — a customer genuinely wants to
 * branch on "this turn was blocked by moderation" differently from "this request was malformed,"
 * e.g. to show different UI copy or log it separately from an ordinary client bug. Always
 * `retryable: false` — retrying with the same input won't change the classification.
 *
 * `"attachment"` (`apps/api/src/guardrails/attachment-security.ts`) is likewise its own category
 * rather than `"validation"` — a rejected attachment (corrupt, tampered metadata, or flagged by a
 * customer's own `scanAttachment` hook) needs its own "please re-upload a different file" UI
 * copy, distinct from both an ordinary malformed request and a moderation block. Always
 * `retryable: false` — the exact same file will fail the exact same way again; the user needs to
 * supply a different one.
 */
export type ErrorCategory =
  | "auth"
  | "authz"
  | "validation"
  | "tool"
  | "provider"
  | "timeout"
  | "rate_limit"
  | "moderation"
  | "attachment"
  | "internal"
  | "other";

export interface ChatError {
  category: ErrorCategory;
  /** Specific, machine-readable, category-scoped — free to grow without touching category. */
  code: string;
  message: string;
  retryable: boolean;
}
