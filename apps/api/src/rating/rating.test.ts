import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Store } from "@sentix-ai/types";
import { ChatRuntimeError } from "../errors/chat-error.js";
import { claimConversation } from "../auth/user-binding.js";
import { MAX_FEEDBACK_LENGTH, authorizeRating, parseRatingRequest } from "./rating.js";

class MemoryStore implements Store {
  readonly map = new Map<string, unknown>();
  async get(key: string) {
    return this.map.get(key);
  }
  async set(key: string, value: unknown) {
    this.map.set(key, value);
  }
  async incr(key: string) {
    const next = ((this.map.get(key) as number) ?? 0) + 1;
    this.map.set(key, next);
    return next;
  }
  async delete(key: string) {
    this.map.delete(key);
  }
}

/** Rejection helper that also checks the error is a deliberate, user-safe `ChatRuntimeError`. */
async function refusal(promise: Promise<unknown>): Promise<ChatRuntimeError> {
  try {
    await promise;
  } catch (caught) {
    assert.ok(caught instanceof ChatRuntimeError, "a refusal must be a ChatRuntimeError, not a raw error");
    return caught;
  }
  assert.fail("expected a refusal");
}

describe("parseRatingRequest (S5)", () => {
  it("accepts a valid rating, with and without feedback", () => {
    assert.deepEqual(parseRatingRequest({ conversationId: "c1", score: 5 }), { ok: true, request: { conversationId: "c1", score: 5 } });
    const withFeedback = parseRatingRequest({ conversationId: "c1", score: 1, feedback: "slow" });
    assert.ok(withFeedback.ok && withFeedback.request.feedback === "slow");
  });

  it("drops unknown fields instead of forwarding them", () => {
    const parsed = parseRatingRequest({ conversationId: "c1", score: 3, isAdmin: true, __proto__: { x: 1 } });
    assert.ok(parsed.ok);
    assert.deepEqual(Object.keys(parsed.request).sort(), ["conversationId", "score"]);
  });

  it("refuses a body that is not an object", () => {
    for (const raw of [undefined, null, "x", 5, [], [{ conversationId: "c1", score: 5 }]]) {
      assert.equal(parseRatingRequest(raw).ok, false, JSON.stringify(raw));
    }
  });

  it("refuses a bad conversationId", () => {
    for (const conversationId of [undefined, "", 7, "x".repeat(201)]) {
      assert.equal(parseRatingRequest({ conversationId, score: 3 }).ok, false, String(conversationId));
    }
  });

  it("refuses a score that is not a whole number from 1 to 5", () => {
    for (const score of [undefined, 0, 6, 2.5, "5", NaN, Infinity, null]) {
      assert.equal(parseRatingRequest({ conversationId: "c1", score }).ok, false, String(score));
    }
  });

  it("refuses feedback that is not text or is too long", () => {
    assert.equal(parseRatingRequest({ conversationId: "c1", score: 3, feedback: 12 }).ok, false);
    assert.equal(parseRatingRequest({ conversationId: "c1", score: 3, feedback: "x".repeat(MAX_FEEDBACK_LENGTH + 1) }).ok, false);
    assert.equal(parseRatingRequest({ conversationId: "c1", score: 3, feedback: "x".repeat(MAX_FEEDBACK_LENGTH) }).ok, true);
  });
});

describe("authorizeRating (S5)", () => {
  const verifyAs = (id: string | null) => async () => (id === null ? null : { id });

  it("refuses a conversation the server has never seen", async () => {
    const error = await refusal(authorizeRating(new MemoryStore(), undefined, { conversationId: "ghost", score: 3 }));
    assert.equal(error.chatError.code, "unknown_conversation");
  });

  it("accepts a known anonymous conversation, with or without verifyAuth", async () => {
    const store = new MemoryStore();
    await store.incr("turnSequence:c1");
    await authorizeRating(store, undefined, { conversationId: "c1", score: 3 });
    await authorizeRating(store, verifyAs(null), { conversationId: "c1", score: 3 });
  });

  it("requires the owner's token for a conversation that belongs to a verified user", async () => {
    const store = new MemoryStore();
    await store.incr("turnSequence:c1");
    await claimConversation(store, "c1", { id: "alice" });

    assert.equal((await refusal(authorizeRating(store, verifyAs(null), { conversationId: "c1", score: 3 }))).chatError.category, "authz");
    assert.equal((await refusal(authorizeRating(store, verifyAs("bob"), { conversationId: "c1", score: 3, token: "bob-token" }))).chatError.category, "authz");
    await authorizeRating(store, verifyAs("alice"), { conversationId: "c1", score: 3, token: "alice-token" });
  });
});
