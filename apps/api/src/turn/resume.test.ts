import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatStreamMessage } from "@sentix-ai/protocol";
import type { Store } from "@sentix-ai/types";
import { createCancelAuthorizer, handleResumeRequest, wrapEmitWithResumeRecording } from "./resume.js";
import { claimConversation } from "../auth/user-binding.js";

class MemoryStore implements Store {
  private readonly map = new Map<string, unknown>();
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

function textMessage(turnId: string, content: string): ChatStreamMessage {
  return { conversationId: "conv-1", turnId, turnSequence: 1, timestamp: new Date().toISOString(), event: { type: "text", content } };
}

function doneMessage(turnId: string): ChatStreamMessage {
  return { conversationId: "conv-1", turnId, turnSequence: 1, timestamp: new Date().toISOString(), event: { type: "done", turnId } };
}

function errorMessage(turnId: string): ChatStreamMessage {
  return {
    conversationId: "conv-1",
    turnId,
    turnSequence: 1,
    timestamp: new Date().toISOString(),
    event: { type: "error", error: { category: "tool", code: "boom", message: "it broke", retryable: true } },
  };
}

describe("handleResumeRequest", () => {
  it("returns expired for a turnId that was never recorded", async () => {
    const response = await handleResumeRequest(new MemoryStore(), undefined, { turnId: "never-happened" });
    assert.deepEqual(response, { state: "expired" });
  });

  it("returns running with accumulated events for a turn still in progress", async () => {
    const store = new MemoryStore();
    const forward: ChatStreamMessage[] = [];
    const emit = wrapEmitWithResumeRecording(store, "conv-1", (m) => forward.push(m));
    emit(textMessage("t1", "Hello"));
    // No `done` yet — still running.
    await new Promise((r) => setTimeout(r, 0)); // let the fire-and-forget record() settle

    const response = await handleResumeRequest(store, undefined, { turnId: "t1" });
    assert.equal(response.state, "running");
    assert.equal(response.events?.length, 1);
  });

  it("does not replay a signal: it is live-only, so a reconnect cannot run a host handler twice", async () => {
    const store = new MemoryStore();
    const forwarded: ChatStreamMessage[] = [];
    const emit = wrapEmitWithResumeRecording(store, "conv-1", (m) => forwarded.push(m));
    const signal: ChatStreamMessage = {
      conversationId: "conv-1", turnId: "t1", turnSequence: 1, timestamp: new Date().toISOString(),
      event: { type: "signal", name: "sentix.locale", payload: { locale: "hi" } },
    };
    emit(textMessage("t1", "Hello"));
    emit(signal);
    emit(doneMessage("t1"));
    await new Promise((r) => setTimeout(r, 0));

    // The live stream still carried the signal...
    assert.equal(forwarded.filter((m) => m.event.type === "signal").length, 1);
    // ...but the resume record keeps every other event and not the signal.
    const response = await handleResumeRequest(store, undefined, { turnId: "t1" });
    assert.equal(response.state, "completed");
    assert.deepEqual(response.events?.map((m) => m.event.type), ["text", "done"]);
  });

  it("returns completed once a done event with no prior error has been recorded", async () => {
    const store = new MemoryStore();
    const emit = wrapEmitWithResumeRecording(store, "conv-1", () => {});
    emit(textMessage("t1", "Hello"));
    emit(doneMessage("t1"));
    await new Promise((r) => setTimeout(r, 0));

    const response = await handleResumeRequest(store, undefined, { turnId: "t1" });
    assert.equal(response.state, "completed");
    assert.equal(response.events?.length, 2);
  });

  it("returns failed with the error when an error preceded done", async () => {
    const store = new MemoryStore();
    const emit = wrapEmitWithResumeRecording(store, "conv-1", () => {});
    emit(errorMessage("t1"));
    emit(doneMessage("t1"));
    await new Promise((r) => setTimeout(r, 0));

    const response = await handleResumeRequest(store, undefined, { turnId: "t1" });
    assert.equal(response.state, "failed");
    assert.equal(response.error?.code, "boom");
  });

  it("B2: an anonymous caller (verifyAuth returns null) may resume a turn of an anonymous conversation", async () => {
    const store = new MemoryStore();
    const emit = wrapEmitWithResumeRecording(store, "conv-1", () => {});
    emit(doneMessage("t1"));
    await new Promise((r) => setTimeout(r, 0));

    const response = await handleResumeRequest(store, async () => null, { turnId: "t1" });
    assert.equal(response.state, "completed");
  });

  it("S4: once a user owns the conversation, an anonymous caller or another user gets expired", async () => {
    const store = new MemoryStore();
    const emit = wrapEmitWithResumeRecording(store, "conv-1", () => {});
    emit(doneMessage("t1"));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(await claimConversation(store, "conv-1", { id: "alice" }), true); // alice speaks first and becomes the owner

    assert.deepEqual(await handleResumeRequest(store, async () => null, { turnId: "t1" }), { state: "expired" });
    assert.deepEqual(await handleResumeRequest(store, async () => ({ id: "bob" }), { turnId: "t1" }), { state: "expired" });
    assert.equal((await handleResumeRequest(store, async () => ({ id: "alice" }), { turnId: "t1" })).state, "completed");
  });

  it("passes the recorded conversationId to verifyAuth, not something the client supplies", async () => {
    const store = new MemoryStore();
    const emit = wrapEmitWithResumeRecording(store, "conv-42", () => {});
    emit(doneMessage("t1"));
    await new Promise((r) => setTimeout(r, 0));

    let seenConversationId: string | undefined;
    await handleResumeRequest(
      store,
      async (_token, context) => {
        seenConversationId = context.conversationId;
        return { id: "u1" };
      },
      { turnId: "t1" },
    );
    assert.equal(seenConversationId, "conv-42");
  });
});

describe("createCancelAuthorizer (B7)", () => {
  it("allows anyone who holds the turn id when there is no verifyAuth", async () => {
    assert.equal(await createCancelAuthorizer(new MemoryStore(), undefined)("c1", undefined), true);
  });

  it("with verifyAuth, lets the conversation's owner and anonymous-conversation callers cancel, and nobody else", async () => {
    const store = new MemoryStore();
    await claimConversation(store, "owned", { id: "alice" });
    const verifyAuth = async (token: unknown) => (token === "alice-token" ? { id: "alice" } : token === "bob-token" ? { id: "bob" } : null);
    const authorize = createCancelAuthorizer(store, verifyAuth);

    assert.equal(await authorize("owned", "alice-token"), true);
    assert.equal(await authorize("owned", "bob-token"), false);
    assert.equal(await authorize("owned", undefined), false);
    assert.equal(await authorize("open", undefined), true);
  });

  it("treats a verifyAuth that throws as not allowed instead of surfacing the error", async () => {
    const authorize = createCancelAuthorizer(new MemoryStore(), async () => {
      throw new Error("auth backend down");
    });
    assert.equal(await authorize("c1", "x"), false);
  });
});
