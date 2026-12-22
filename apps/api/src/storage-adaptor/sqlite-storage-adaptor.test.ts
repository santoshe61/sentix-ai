import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SqliteStorageAdaptor } from "./sqlite-storage-adaptor.js";

describe("SqliteStorageAdaptor", () => {
  it("loadConversation returns null for a conversation that was never saved to", async () => {
    const adaptor = new SqliteStorageAdaptor(":memory:");
    assert.equal(await adaptor.loadConversation("nope"), null);
  });

  it("saveMessage creates the conversation and the message can be loaded back in order", async () => {
    const adaptor = new SqliteStorageAdaptor(":memory:");
    await adaptor.saveMessage("conv-1", { role: "user", content: "Hi", turnId: "t1", sequence: 1 });
    await adaptor.saveMessage("conv-1", {
      role: "assistant",
      content: "Hello!",
      conversationId: "conv-1",
      turnId: "t1",
      sequence: 2,
      signature: "sig",
    });

    const loaded = await adaptor.loadConversation("conv-1");
    assert.ok(loaded);
    assert.equal(loaded.conversation.conversationId, "conv-1");
    assert.equal(loaded.messages.length, 2);
    assert.equal(loaded.messages[0].content, "Hi");
    assert.equal(loaded.messages[1].content, "Hello!");
  });

  it("saveMessage twice with the same sequence overwrites rather than duplicating", async () => {
    const adaptor = new SqliteStorageAdaptor(":memory:");
    await adaptor.saveMessage("conv-1", { role: "user", content: "First draft", turnId: "t1", sequence: 1 });
    await adaptor.saveMessage("conv-1", { role: "user", content: "Corrected", turnId: "t1", sequence: 1 });
    const loaded = await adaptor.loadConversation("conv-1");
    assert.equal(loaded?.messages.length, 1);
    assert.equal(loaded?.messages[0].content, "Corrected");
  });

  it("saveFeedback does not throw and is independent of conversation existence", async () => {
    const adaptor = new SqliteStorageAdaptor(":memory:");
    await assert.doesNotReject(adaptor.saveFeedback({ conversationId: "conv-1", score: 5, feedback: "Great!" }));
  });

  it("deleteConversation removes messages so loadConversation returns null again", async () => {
    const adaptor = new SqliteStorageAdaptor(":memory:");
    await adaptor.saveMessage("conv-1", { role: "user", content: "Hi", turnId: "t1", sequence: 1 });
    await adaptor.deleteConversation("conv-1");
    assert.equal(await adaptor.loadConversation("conv-1"), null);
  });
});
