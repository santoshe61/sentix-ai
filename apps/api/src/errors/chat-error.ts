import type { ChatError, ErrorCategory } from "@sentix-ai/protocol";

/**
 * A real `Error` subclass carrying a protocol `ChatError` — thrown (not just constructed and
 * returned) everywhere in this package that needs to signal a turn-ending failure, so normal JS
 * exception handling (stack traces, `catch`, `instanceof`) works throughout the turn pipeline
 * instead of a bare object needing special-cased propagation. `turn-pipeline.ts` is the one
 * place that catches this specifically and turns `.chatError` into the outgoing `error`
 * protocol event; any *other* thrown error gets wrapped as an `internal`-category `ChatError`
 * there instead, so nothing ever reaches the client as a raw, unclassified exception.
 */
export class ChatRuntimeError extends Error {
  readonly chatError: ChatError;

  constructor(chatError: ChatError) {
    super(chatError.message);
    this.name = "ChatRuntimeError";
    this.chatError = chatError;
  }
}

/**
 * Builds and throws a `ChatRuntimeError` with consistent shape — every place in this package
 * that needs to fail a turn goes through here instead of an ad hoc `throw new Error(...)`, so
 * `category`/`retryable` pairings stay consistent (e.g. `"validation"` errors are never
 * accidentally marked `retryable: true` — retrying with the same bad input would just fail
 * again).
 *
 * `code` is free-form within its `category` per the design doc → "## Error taxonomy":
 * specific and machine-readable, allowed to grow without touching the `category` enum.
 */
function chatError(category: ErrorCategory, code: string, message: string, retryable: boolean): ChatRuntimeError {
  return new ChatRuntimeError({ category, code, message, retryable });
}

/** `verifyAuth` rejected the token, or a `requiresAuth` tool ran with no authenticated principal. */
export function authError(code: string, message: string): ChatRuntimeError {
  return chatError("auth", code, message, false);
}

/** Gateway `authorize()` denied a tool call — the caller is authenticated but not allowed to do this. */
export function authzError(code: string, message: string): ChatRuntimeError {
  return chatError("authz", code, message, false);
}

/** Zod schema validation failed on tool input or output. Never retryable with the same input —
 *  the caller (model or tool) needs to produce a different value, not just try again. */
export function validationError(code: string, message: string): ChatRuntimeError {
  return chatError("validation", code, message, false);
}

/** A tool's `execute()` threw. Retryable by default — most tool failures (a downstream API
 *  hiccup) are transient; pass `retryable: false` explicitly at the call site when they aren't. */
export function toolError(code: string, message: string, retryable = true): ChatRuntimeError {
  return chatError("tool", code, message, retryable);
}

/** The LLM provider call itself failed (rate limit, outage, malformed response). */
export function providerError(code: string, message: string, retryable = true): ChatRuntimeError {
  return chatError("provider", code, message, retryable);
}

/** A configured timeout (request/LLM-call/tool/turn-budget) was exceeded — see `gateway.ts`. */
export function timeoutError(code: string, message: string): ChatRuntimeError {
  return chatError("timeout", code, message, true);
}

/** A `GatewayConfig.rateLimits` rule was exceeded. */
export function rateLimitError(code: string, message: string): ChatRuntimeError {
  return chatError("rate_limit", code, message, true);
}

/** Content-moderation blocked this turn's input or output — `guardrails/moderation.ts`. Never
 *  retryable with the same content — see `ErrorCategory`'s own doc comment on `"moderation"`. */
export function moderationError(code: string, message: string): ChatRuntimeError {
  return chatError("moderation", code, message, false);
}

/** An attachment failed verification — corrupted/tampered metadata, or flagged by a customer's
 *  own `scanAttachment` hook (`guardrails/attachment-security.ts`). Never retryable with the same
 *  file — see `ErrorCategory`'s own doc comment on `"attachment"`. */
export function attachmentError(code: string, message: string): ChatRuntimeError {
  return chatError("attachment", code, message, false);
}

/** An unexpected failure inside the framework itself, not attributable to the caller's input. */
export function internalError(code: string, message: string): ChatRuntimeError {
  return chatError("internal", code, message, true);
}

/** What an end user sees for any failure the framework did not classify itself (S2). */
export const GENERIC_ERROR_MESSAGE = "Something went wrong. Please try again.";

/**
 * Turns any caught value into a protocol `ChatError` — a `ChatRuntimeError` unwraps to its own
 * `chatError` (its message was written by this package or by a tool author, for the user);
 * anything else (a raw `Error`, a thrown non-Error value, a provider SDK exception, a database
 * or network error) becomes an `internal`-category error with a GENERIC message.
 *
 * S2: the raw message used to be copied through, and the widget shows `error.message` to the
 * visitor, so internals (hostnames, SQL, provider account hints, file paths) could reach end
 * users. The detail is now only logged on the server. Used at the top of `turn-pipeline.ts`'s
 * per-turn try/catch, in `run-turn.ts` for provider stream errors, and in the HTTP layer.
 */
export function toChatError(caught: unknown): ChatError {
  if (caught instanceof ChatRuntimeError) return caught.chatError;
  console.error("[chatbot] unhandled error (hidden from the user):", caught);
  return internalError("unhandled", GENERIC_ERROR_MESSAGE).chatError;
}
