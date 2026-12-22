import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SignedMessage } from "@sentix-ai/protocol";

/**
 * Generates a random ephemeral signing key — used when `security.transcriptSigningSecret` is
 * left unset. Fine for a single instance (it signs and verifies with the same key all process
 * lifetime); the caller is responsible for the multi-instance warning (see
 * `config/validate.ts`), this function just produces the key.
 */
export function generateEphemeralSecret(): string {
  return randomBytes(32).toString("hex");
}

/** The exact field set `SignedMessage.signature` binds over — order matters, this is a fixed
 *  wire format for the HMAC input, not just "the fields." See `SignedMessage`'s doc comment on
 *  `packages/protocol/src/transcript.ts` for why each field is included. */
function canonicalPayload(message: Omit<SignedMessage, "signature">): string {
  return JSON.stringify({
    role: message.role,
    content: message.content,
    conversationId: message.conversationId,
    turnId: message.turnId,
    sequence: message.sequence,
  });
}

/**
 * Signs one backend-authored (assistant/tool) message. Returns the full `SignedMessage`,
 * `signature` included — this is what gets sent to the client as part of the turn's response
 * when no `storageAdaptor` is configured, and what the client is expected to resend verbatim on
 * its next turn as part of `transcriptSoFar`.
 */
export function signMessage(message: Omit<SignedMessage, "signature">, secret: string): SignedMessage {
  const signature = createHmac("sha256", secret).update(canonicalPayload(message)).digest("hex");
  return { ...message, signature };
}

/**
 * Recomputes the HMAC over `signed`'s own fields and compares it against `signed.signature` in
 * constant time (`timingSafeEqual` — a message-forgery detector is exactly the kind of
 * comparison that shouldn't leak timing information about how much of the guess was right).
 * Returns `false` (never throws) for a wrong-length signature so a malformed/tampered value
 * fails closed instead of crashing the caller.
 */
export function verifyMessage(signed: SignedMessage, secret: string): boolean {
  const expected = createHmac("sha256", secret).update(canonicalPayload(signed)).digest("hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  const actualBuffer = Buffer.from(signed.signature, "hex");
  if (expectedBuffer.length !== actualBuffer.length) return false;
  return timingSafeEqual(expectedBuffer, actualBuffer);
}
