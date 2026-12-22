import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Store, TieredStoreOptions } from "@sentix-ai/types";
import { openSqlite } from "./sqlite.js";

const DEFAULT_SQLITE_PATH = ".chatbot/store.sqlite";
const DEFAULT_MAX_MEMORY_ENTRIES = 10_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS store (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);
`;

interface MemoryEntry {
  value: unknown;
  expiresAt: number | null;
}

/**
 * The bundled default `Store` — every write goes to `node:sqlite` (so it survives a restart on
 * the same disk), and a bounded in-memory `Map` caches reads; nothing is ever evicted. the design doc → "## Multi-instance deployment" is explicit
 * about why: evicting an idempotency key or a rate-limit counter under memory pressure would
 * silently weaken exactly the guarantees `Store` exists to provide, so overflow goes to disk
 * instead of dropping data. Still single-instance/local-disk — the same caveat the doc gives
 * every zero-dependency default in this codebase (multi-replica deployments need a shared
 * `Store` implementation via this same interface).
 *
 * TTL is lazy: an expired entry is only actually removed the next time it's read or written,
 * not proactively swept — simplest correct behavior for what `Store` is used for (rate-limit
 * counters and idempotency/resume keys, all short-lived and read far more than they're
 * background-scanned).
 */
export class TieredStore implements Store {
  private readonly memory = new Map<string, MemoryEntry>();
  private readonly maxMemoryEntries: number;
  private readonly db: DatabaseSync;

  constructor(options: TieredStoreOptions = {}) {
    this.maxMemoryEntries = options.maxMemoryEntries ?? DEFAULT_MAX_MEMORY_ENTRIES;
    const path = options.sqliteFilePath ?? DEFAULT_SQLITE_PATH;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = openSqlite(path, SCHEMA);
  }

  async get(key: string): Promise<unknown> {
    return this.read(key);
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const expiresAt = ttlSeconds !== undefined ? Date.now() + ttlSeconds * 1000 : null;
    this.write(key, value, expiresAt);
  }

  async incr(key: string, ttlSeconds?: number): Promise<number> {
    // Fixed-window counter semantics: the first incr() for a key establishes the window's
    // expiry; later incr() calls within that window bump the count without extending it. Once
    // expired (or on first use), the window resets.
    //
    // Everything below is synchronous on purpose (no `await` between the read and the write).
    // The old version awaited `get()` first, so two calls started in the same tick could both
    // read the same value and both return the same number, which broke "exactly one caller gets
    // 1" uses such as a lock. JavaScript runs this method to completion before any other call,
    // so a plain read-modify-write is atomic here.
    const current = this.read(key);
    const next = typeof current === "number" ? current + 1 : 1;
    const expiresAt =
      typeof current === "number" ? this.currentExpiry(key) : ttlSeconds !== undefined ? Date.now() + ttlSeconds * 1000 : null;
    this.write(key, next, expiresAt);
    return next;
  }

  async delete(key: string): Promise<void> {
    this.memory.delete(key);
    this.db.prepare("DELETE FROM store WHERE key = ?").run(key);
  }

  /** Looks a key up in memory first, then on disk. Synchronous so `incr` can stay atomic. */
  private read(key: string): unknown {
    const memoryHit = this.readMemory(key);
    if (memoryHit !== undefined) return memoryHit.value;
    return this.readDb(key);
  }

  /**
   * Writes through (S8): every write goes to sqlite, and also to the in-memory tier while that
   * has room. Before this, only entries that overflowed the memory tier ever reached disk, so a
   * restart lost every rate-limit counter, idempotency key and resume record, which is the
   * opposite of what this store promises. The memory tier is now purely a read cache; sqlite is
   * the record. If the memory tier is full and the key is new, only sqlite gets it (nothing is
   * evicted, same rule as before).
   */
  private write(key: string, value: unknown, expiresAt: number | null): void {
    if (this.memory.has(key) || this.memory.size < this.maxMemoryEntries) {
      this.memory.set(key, { value, expiresAt });
    }
    this.db
      .prepare("INSERT INTO store (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at")
      .run(key, JSON.stringify(value), expiresAt);
  }

  private readMemory(key: string): MemoryEntry | undefined {
    const entry = this.memory.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
      this.memory.delete(key);
      return undefined;
    }
    return entry;
  }

  private readDb(key: string): unknown {
    const row = this.db.prepare("SELECT value, expires_at FROM store WHERE key = ?").get(key) as
      | { value: string; expires_at: number | null }
      | undefined;
    if (!row) return undefined;
    if (row.expires_at !== null && row.expires_at <= Date.now()) {
      this.db.prepare("DELETE FROM store WHERE key = ?").run(key);
      return undefined;
    }
    return JSON.parse(row.value);
  }

  /** Looks up the still-live expiry for `key` in whichever tier currently holds it — used by
   *  `incr()` so a repeated increment doesn't reset the window on every call. */
  private currentExpiry(key: string): number | null {
    const memoryEntry = this.memory.get(key);
    if (memoryEntry) return memoryEntry.expiresAt;
    const row = this.db.prepare("SELECT expires_at FROM store WHERE key = ?").get(key) as
      | { expires_at: number | null }
      | undefined;
    return row?.expires_at ?? null;
  }
}
