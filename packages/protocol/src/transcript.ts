import type { ConversationId, TurnId, MessageSequence } from "./identifiers.js";

/**
 * Applies only when no storageAdaptor is configured (client-held history mode). Signed over
 * {content, role, conversationId, turnId, sequence} — `sequence` is what makes reordering and
 * cross-turn/cross-conversation replay detectable: a message can't be moved to another
 * position without invalidating its signature. Deletion (omitting a message on resend) is a
 * deliberately accepted gap — it only removes context, never fabricates it.
 *
 * Provenance only. A valid signature proves the backend really said this; it proves nothing
 * about whether it's still true or safe to act on — no consequential tool decision may be
 * derived from transcript content, signed or not. See the Trust model decision.
 */
export interface SignedMessage {
  role: "assistant" | "tool";
  content: string;
  conversationId: ConversationId;
  turnId: TurnId;
  sequence: MessageSequence;
  signature: string;
}

/** No signature — already untrusted input regardless, same tier as any other user message. */
export interface UserTranscriptMessage {
  role: "user";
  content: string;
  turnId: TurnId;
  sequence: MessageSequence;
}

export type TranscriptEntry = SignedMessage | UserTranscriptMessage;

/**
 * An unsigned or invalid entry claiming role "assistant"/"tool" must never be presented to the
 * Agent Runtime as assistant/tool-authored history — drop it entirely, never downgrade/relabel
 * it as user-provided context (that would let forged content back in under a different name).
 */
export function isVerifiedHistoryEntry(
  entry: TranscriptEntry,
  verify: (signed: SignedMessage) => boolean,
): boolean {
  if (entry.role === "user") return true;
  return verify(entry);
}
