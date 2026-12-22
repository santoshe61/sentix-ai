/** Client-generated, unguessable, bound to the authenticated session/user where verifyAuth applies. */
export type ConversationId = string;

/** Unique per turn. Not a sequence number — see TurnSequence for ordering. */
export type TurnId = string;

/** Per-conversation creation-order number for turns, carried alongside TurnId. */
export type TurnSequence = number;

/** One tool invocation within a turn. Always generated, regardless of whether Store is configured. */
export type ToolCallId = string;

/**
 * Per-conversation, globally monotonic (not reset per turn) position of a backend-authored
 * message. Distinct from TurnSequence: this orders messages, TurnSequence orders turns.
 * Part of what a SignedMessage's signature binds over — see transcript.ts.
 */
export type MessageSequence = number;
