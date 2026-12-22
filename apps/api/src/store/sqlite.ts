import { DatabaseSync } from "node:sqlite";

/**
 * Opens (creating if necessary) a `node:sqlite` database and applies `schemaSql` — shared by
 * `tiered-store.ts` (operational overflow: rate limits, idempotency, resume state) and
 * `storage-adaptor/sqlite-storage-adaptor.ts` (conversation content). Two separate database
 * *files* by default, not one shared file — the design doc keeps `Store` and
 * `StorageAdaptor` as deliberately independent concerns (a customer with compliance
 * constraints might want rate limiting without persisting any conversation content), so their
 * default backing stores stay independent too; this helper is shared code, not a shared file.
 *
 * `node:sqlite` needs Node >= 22.5 (`DatabaseSync`) — this package's `engines` field already
 * requires that; nothing here softens or works around an older runtime.
 *
 * @param path - A file path, or `":memory:"` for a non-persistent database (used by tests).
 * @param schemaSql - `CREATE TABLE IF NOT EXISTS ...` statements — idempotent by construction,
 *   safe to run on every open.
 */
export function openSqlite(path: string, schemaSql: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(schemaSql);
  return db;
}
