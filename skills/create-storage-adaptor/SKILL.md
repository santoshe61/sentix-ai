---
name: create-storage-adaptor
description: Scaffold a new StorageAdaptor implementation (conversation persistence — messages, feedback, deletion) for a specific backing store such as Postgres or MongoDB, following the @sentix-ai/types StorageAdaptor contract.
---

# Create a Storage Adaptor

Scaffolds an implementation of the `StorageAdaptor` interface from
`packages/types/src/storage-adaptor.ts` — the **optional** interface a customer configures
when they want the backend to hold conversation history server-side instead of the
client-held-and-signed default. Do not confuse this with `Store` (`packages/types/src/store.ts`):
`Store` is short-lived operational state (rate limits, idempotency, resume) and never holds
conversation content; `StorageAdaptor` is the opposite — long-lived conversation content and
nothing else. Read both files, plus the design doc → `## Conversation persistence:
storageAdaptor`, before generating anything, so the distinction is never blurred in the
output.

## Before generating, ask

1. **Backing store** — what is this adaptor for (Postgres, MongoDB, DynamoDB, a customer's
   own existing service, ...)? This decides the one dependency (if any) the generated code
   is allowed to take on — see `## Code quality` in `CLAUDE.md`: minimal, and only the
   official/lightweight driver for that store, never an ORM unless explicitly requested.
2. **Where the file should live.** Two cases:
   - Scaffolding an official adaptor inside this monorepo → a new workspace package,
     `packages/storage-adaptor-<name>/`, mirroring the existing `packages/protocol` /
     `packages/types` layout (own `package.json` naming it `@sentix-ai/storage-adaptor-<name>`,
     `tsconfig.json` extending `tsconfig.base.json`, `src/index.ts`).
   - Scaffolding for a customer's own app (e.g. Zymm's or Inboice CRM's backend, per
     the design doc → `# Use cases`) → ask for the target path directly; there is no
     fixed convention outside this repo, since `StorageAdaptor` is meant to be authored
     wherever `createChatbotServer()` is called.
3. **Connection details it needs** (connection string / client instance passed in, table or
   collection naming) — enough to write a real constructor signature, not a stub with `any`.

## What to generate

A class implementing `StorageAdaptor`, imported from `sentix-ai/types`. (Inside this monorepo's own packages the internal
workspace name `@sentix-ai/types` resolves to the same module.) All four methods are
required — never generate a partial adaptor:

```ts
import type {
  StorageAdaptor,
  ConversationRecord,
} from "sentix-ai/types";
import type { ConversationId, TranscriptEntry, RatingSubmission } from "sentix-ai/protocol";

/**
 * StorageAdaptor backed by <BACKING STORE>. Persists conversation metadata, the message
 * transcript, and end-of-conversation feedback — nothing else. See
 * the design doc → "## Conversation persistence: storageAdaptor" for why this stays a
 * separate interface from `Store` rather than merging the two: different data, different
 * retention stakes, independently optional for a customer with real compliance constraints.
 */
export class <Name>StorageAdaptor implements StorageAdaptor {
  /**
   * @param connection - <explain what's passed in: a pool, a client, a connection string,
   *   whatever this backing store actually needs — never `any`>
   */
  constructor(private readonly connection: <ConnectionType>) {}

  /**
   * Persists one message as it's emitted. Called per-message, streaming-friendly — never
   * buffer a whole turn before calling this, the framework relies on it being cheap and
   * immediate so a dropped connection mid-turn doesn't lose already-emitted messages.
   */
  async saveMessage(conversationId: ConversationId, message: TranscriptEntry): Promise<void> {
    // 1. <explain the write — insert/upsert into the messages table/collection>
    // 2. <explain any ordering/uniqueness guarantee this backing store gives you, if any>
  }

  /**
   * Loads a conversation's full history so the backend can be authoritative for it instead
   * of trusting a client-resent transcript. Returns null if the conversationId is unknown —
   * never throws for "not found", only for a genuine backing-store failure.
   */
  async loadConversation(
    conversationId: ConversationId,
  ): Promise<{ conversation: ConversationRecord; messages: TranscriptEntry[] } | null> {
    // 1. <explain fetching the conversation row/document>
    // 2. <explain fetching messages in the correct order — this must match the `sequence`
    //    field's meaning in the protocol, not just insertion order if the store doesn't
    //    guarantee that>
  }

  /** Persists the 1–5 rating + optional feedback text, emitted once per conversation. */
  async saveFeedback(feedback: RatingSubmission): Promise<void> {
    // <explain the write>
  }

  /**
   * Deletes a conversation and everything persisted for it (messages, feedback, metadata).
   * Exists because the moment content is persisted server-side, honoring an end user's
   * deletion request can't require hand-rolled deletes against a schema this package owns —
   * this method is that hook. Must be a real delete, not a soft-delete/tombstone, unless the
   * customer's own retention policy explicitly calls for one (state that assumption in a
   * comment if so, don't silently pick one).
   */
  async deleteConversation(conversationId: ConversationId): Promise<void> {
    // <explain the delete — and whether it cascades to messages/feedback in one transaction
    //  or requires multiple calls, given this backing store's guarantees>
  }
}
```

Fill in every `<...>` placeholder with real, specific reasoning for the chosen backing
store — the point of the detailed comments (`CLAUDE.md` → `## Code quality`) is that a
contributor unfamiliar with this backing store can still follow *why* each step is there,
not just *what* line of code runs.

## After generating

Follow `CLAUDE.md` → `## Every code change` in full: add the `changelog/yyyy-mm-dd-v{n}.md`
entry, update `README.md` if this adaptor is documented there or is the first of its kind,
and re-read the user's original request to confirm the backing store, file location, and all
four methods were actually covered before calling the task done.
