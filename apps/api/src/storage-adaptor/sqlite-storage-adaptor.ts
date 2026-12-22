import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ConversationId, RatingSubmission, TranscriptEntry } from "@sentix-ai/protocol";
import type { ConversationRecord, StorageAdaptor } from "@sentix-ai/types";
import { openSqlite } from "../store/sqlite.js";

const DEFAULT_SQLITE_PATH = ".chatbot/conversations.sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  conversation_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  agent_identity TEXT,
  agent_state TEXT
);
CREATE TABLE IF NOT EXISTS messages (
  conversation_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY (conversation_id, sequence)
);
CREATE TABLE IF NOT EXISTS feedback (
  conversation_id TEXT NOT NULL,
  score INTEGER NOT NULL,
  feedback TEXT,
  created_at TEXT NOT NULL
);
`;

/**
 * The bundled default `StorageAdaptor` — zero-dependency `node:sqlite`, same "ships free,
 * swap in Postgres/Mongo for a shared/production deployment" pattern as `TieredStore`. A
 * separate database file from `TieredStore`'s by default (`.chatbot/conversations.sqlite` vs
 * `.chatbot/store.sqlite`) — see `store/sqlite.ts`'s doc comment for why the two stay
 * independent even though both happen to use `node:sqlite` today.
 *
 * `ConversationRecord.agentIdentity`/`agentState` have no dedicated write path in the
 * `StorageAdaptor` interface (only `saveMessage` touches a conversation row) — this adaptor
 * only ever sets them at first-message creation time and never updates them after, which is a
 * real gap in what's persisted, not something this implementation can paper over without
 * inventing a method the interface doesn't declare.
 */
export class SqliteStorageAdaptor implements StorageAdaptor {
  private readonly db: DatabaseSync;

  constructor(sqliteFilePath: string = DEFAULT_SQLITE_PATH) {
    if (sqliteFilePath !== ":memory:") mkdirSync(dirname(sqliteFilePath), { recursive: true });
    this.db = openSqlite(sqliteFilePath, SCHEMA);
  }

  async saveMessage(conversationId: ConversationId, message: TranscriptEntry): Promise<void> {
    const now = new Date().toISOString();
    this.db
      .prepare(
        "INSERT INTO conversations (conversation_id, created_at, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(conversation_id) DO UPDATE SET updated_at = excluded.updated_at",
      )
      .run(conversationId, now, now);
    this.db
      .prepare(
        "INSERT INTO messages (conversation_id, sequence, entry) VALUES (?, ?, ?) " +
          "ON CONFLICT(conversation_id, sequence) DO UPDATE SET entry = excluded.entry",
      )
      .run(conversationId, message.sequence, JSON.stringify(message));
  }

  async loadConversation(
    conversationId: ConversationId,
  ): Promise<{ conversation: ConversationRecord; messages: TranscriptEntry[] } | null> {
    const conversationRow = this.db
      .prepare("SELECT conversation_id, created_at, updated_at, agent_identity, agent_state FROM conversations WHERE conversation_id = ?")
      .get(conversationId) as
      | { conversation_id: string; created_at: string; updated_at: string; agent_identity: string | null; agent_state: string | null }
      | undefined;
    if (!conversationRow) return null;

    const messageRows = this.db
      .prepare("SELECT entry FROM messages WHERE conversation_id = ? ORDER BY sequence ASC")
      .all(conversationId) as Array<{ entry: string }>;

    return {
      conversation: {
        conversationId: conversationRow.conversation_id,
        createdAt: conversationRow.created_at,
        updatedAt: conversationRow.updated_at,
        agentIdentity: conversationRow.agent_identity ? JSON.parse(conversationRow.agent_identity) : undefined,
        agentState: conversationRow.agent_state ? JSON.parse(conversationRow.agent_state) : undefined,
      },
      messages: messageRows.map((row) => JSON.parse(row.entry) as TranscriptEntry),
    };
  }

  async saveFeedback(feedback: RatingSubmission): Promise<void> {
    this.db
      .prepare("INSERT INTO feedback (conversation_id, score, feedback, created_at) VALUES (?, ?, ?, ?)")
      .run(feedback.conversationId, feedback.score, feedback.feedback ?? null, new Date().toISOString());
  }

  async deleteConversation(conversationId: ConversationId): Promise<void> {
    this.db.prepare("DELETE FROM messages WHERE conversation_id = ?").run(conversationId);
    this.db.prepare("DELETE FROM feedback WHERE conversation_id = ?").run(conversationId);
    this.db.prepare("DELETE FROM conversations WHERE conversation_id = ?").run(conversationId);
  }
}
