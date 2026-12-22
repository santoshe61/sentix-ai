/**
 * Generates a client-side identifier for a new conversation or turn.
 *
 * the design doc → "## Identifiers" requires `conversationId`/`turnId` to be
 * client-generated and unguessable (never sequential/predictable) — `crypto.randomUUID()`
 * satisfies both with zero external dependencies: it's a standard Web Crypto API method
 * available in every browser this widget ships to, no polyfill/package needed.
 *
 * @returns A UUIDv4 string, unique and non-guessable enough to serve as a conversationId or
 *   turnId.
 */
export function generateId(): string {
  return crypto.randomUUID();
}
