/**
 * Rate limits, tool-call dedupe (toolCallId), stream-resume state — never conversation
 * content (see storage-adaptor.ts for that, deliberately a separate interface).
 */
export interface Store {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, ttlSeconds?: number): Promise<void>;
  incr(key: string, ttlSeconds?: number): Promise<number>;
  delete(key: string): Promise<void>;
}

/**
 * The default implementation's shape: bounded in-memory for speed, overflow spills to a
 * bundled node:sqlite backing rather than being evicted — evicting under a load spike would
 * silently weaken idempotency/rate-limit guarantees exactly when they matter most. Still
 * single-instance/local-disk; does not change the multi-instance degradation table.
 */
export interface TieredStoreOptions {
  /** Bound before overflow spills to sqlite. A sensible default, always configurable. */
  maxMemoryEntries?: number;
  sqliteFilePath?: string;
}
