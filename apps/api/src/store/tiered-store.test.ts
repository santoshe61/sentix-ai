import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TieredStore } from "./tiered-store.js";

describe("TieredStore get/set/delete", () => {
  it("round-trips a value through the memory tier", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    await store.set("key", { hello: "world" });
    assert.deepEqual(await store.get("key"), { hello: "world" });
  });

  it("returns undefined for a key that was never set", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    assert.equal(await store.get("missing"), undefined);
  });

  it("delete removes the value", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    await store.set("key", "value");
    await store.delete("key");
    assert.equal(await store.get("key"), undefined);
  });

  it("overflows to sqlite once the memory tier is full, and still reads back correctly", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:", maxMemoryEntries: 2 });
    await store.set("a", "1");
    await store.set("b", "2");
    await store.set("c", "3"); // overflow — memory tier already has 2 entries
    assert.equal(await store.get("a"), "1");
    assert.equal(await store.get("b"), "2");
    assert.equal(await store.get("c"), "3");
  });

  it("an expired entry (ttlSeconds elapsed) reads back as undefined", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    await store.set("key", "value", -1); // already expired
    assert.equal(await store.get("key"), undefined);
  });
});

describe("TieredStore.incr", () => {
  it("starts at 1 for a new key", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    assert.equal(await store.incr("counter"), 1);
  });

  it("increments an existing key", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    await store.incr("counter");
    await store.incr("counter");
    assert.equal(await store.incr("counter"), 3);
  });

  it("a repeated incr within the same TTL window does not reset the window's expiry", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    await store.incr("counter", 100);
    await store.incr("counter", 100); // should not extend — window was already set on the first call
    assert.equal(await store.get("counter"), 2);
  });

  it("resets to 1 once the previous window has expired", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    await store.incr("counter", -1); // immediately-expired window
    assert.equal(await store.incr("counter", 100), 1);
  });
});

describe("TieredStore durability (S8)", () => {
  it("a value, a counter and its expiry survive a restart (a second store on the same file)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tiered-store-"));
    try {
      const file = join(dir, "store.sqlite");
      const before = new TieredStore({ sqliteFilePath: file });
      await before.set("session", { user: "a" });
      await before.incr("counter", 1000);
      await before.incr("counter", 1000);
      await before.set("gone", "x", -1);

      // A fresh instance has an empty memory tier, exactly like a process after a restart.
      const after = new TieredStore({ sqliteFilePath: file });
      assert.deepEqual(await after.get("session"), { user: "a" });
      assert.equal(await after.get("counter"), 2);
      assert.equal(await after.incr("counter", 1000), 3, "counting continues instead of restarting at 1");
      assert.equal(await after.get("gone"), undefined, "an expired entry stays expired");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("delete is durable too", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tiered-store-"));
    try {
      const file = join(dir, "store.sqlite");
      const before = new TieredStore({ sqliteFilePath: file });
      await before.set("key", "value");
      await before.delete("key");
      assert.equal(await new TieredStore({ sqliteFilePath: file }).get("key"), undefined);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("TieredStore.incr atomicity", () => {
  it("two incr calls started in the same tick never return the same number", async () => {
    const store = new TieredStore({ sqliteFilePath: ":memory:" });
    // Started together, without awaiting in between: this is the shape of two concurrent
    // requests taking a lock with incr, where exactly one must see 1.
    const results = await Promise.all([store.incr("lock", 30), store.incr("lock", 30), store.incr("lock", 30)]);
    assert.deepEqual([...results].sort(), [1, 2, 3]);
  });
});
