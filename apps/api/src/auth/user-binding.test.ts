import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Store } from "@sentix-ai/types";
import { claimConversation, deriveUserBindingKey, mayUseConversation } from "./user-binding.js";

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

describe("deriveUserBindingKey", () => {
  it("uses an id-like field when the user object has one", () => {
    assert.equal(deriveUserBindingKey({ id: 7, name: "a" }), "id:7");
    assert.equal(deriveUserBindingKey({ sub: "abc" }), "id:abc");
  });

  it("hashes a user object without an id, independent of property order", () => {
    assert.equal(deriveUserBindingKey({ a: 1, b: 2 }), deriveUserBindingKey({ b: 2, a: 1 }));
    assert.notEqual(deriveUserBindingKey({ a: 1 }), deriveUserBindingKey({ a: 2 }));
  });

  it("returns null for no user", () => {
    assert.equal(deriveUserBindingKey(undefined), null);
    assert.equal(deriveUserBindingKey(null), null);
  });
});

describe("claimConversation (S4)", () => {
  it("leaves an anonymous conversation open and records no owner", async () => {
    const store = new MemoryStore();
    assert.equal(await claimConversation(store, "c1", undefined), true);
    assert.equal(await claimConversation(store, "c1", undefined), true);
    assert.equal(store.map.size, 0);
  });

  it("binds the conversation to the first verified user and refuses everyone else", async () => {
    const store = new MemoryStore();
    assert.equal(await claimConversation(store, "c1", { id: "alice" }), true);
    assert.equal(await claimConversation(store, "c1", { id: "alice" }), true);
    assert.equal(await claimConversation(store, "c1", { id: "bob" }), false);
    assert.equal(await claimConversation(store, "c1", undefined), false, "an anonymous caller (e.g. after logout) is refused too");
  });

  it("lets an anonymous conversation be taken by a user who logs in later", async () => {
    const store = new MemoryStore();
    assert.equal(await claimConversation(store, "c1", undefined), true);
    assert.equal(await claimConversation(store, "c1", { id: "alice" }), true);
    assert.equal(await claimConversation(store, "c1", { id: "bob" }), false);
  });

  it("keeps different conversations independent", async () => {
    const store = new MemoryStore();
    await claimConversation(store, "c1", { id: "alice" });
    assert.equal(await claimConversation(store, "c2", { id: "bob" }), true);
  });
});

describe("mayUseConversation", () => {
  it("never creates an owner record", async () => {
    const store = new MemoryStore();
    assert.equal(await mayUseConversation(store, "c1", { id: "alice" }), true);
    assert.equal(store.map.size, 0);
  });

  it("follows the recorded owner", async () => {
    const store = new MemoryStore();
    await claimConversation(store, "c1", { id: "alice" });
    assert.equal(await mayUseConversation(store, "c1", { id: "alice" }), true);
    assert.equal(await mayUseConversation(store, "c1", { id: "bob" }), false);
    assert.equal(await mayUseConversation(store, "c1", undefined), false);
  });
});
