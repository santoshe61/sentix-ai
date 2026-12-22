import type { ConversationId } from "@sentix-ai/protocol";
import type { TranscriptEntry } from "@sentix-ai/protocol";
import type { RatingSubmission } from "@sentix-ai/protocol";

export interface ConversationRecord {
  conversationId: ConversationId;
  createdAt: string;
  updatedAt: string;
  agentIdentity?: { name: string; avatar?: string; type: "bot" | "human" };
  agentState?: { label: string; icon?: string };
}

/**
 * Optional. Configuring one flips who's authoritative for history: unconfigured, the client
 * holds and resends the transcript (see the signing scheme in @sentix-ai/protocol); configured,
 * the backend loads its own copy via loadConversation and the client sends only a
 * conversationId reference — the signing mechanism becomes moot.
 *
 * Deliberately minimal, not a general persistence layer: the framework already emits events
 * for everything, so a customer whose needs outgrow this (analytics, custom retention,
 * export pipelines) already has a strictly more powerful escape hatch. deleteConversation
 * exists because the moment content is actually persisted, honoring a deletion request
 * shouldn't require hand-rolled deletes against a schema this package owns.
 */
export interface StorageAdaptor {
  saveMessage(conversationId: ConversationId, message: TranscriptEntry): Promise<void>;
  loadConversation(
    conversationId: ConversationId,
  ): Promise<{ conversation: ConversationRecord; messages: TranscriptEntry[] } | null>;
  saveFeedback(feedback: RatingSubmission): Promise<void>;
  deleteConversation(conversationId: ConversationId): Promise<void>;
}
