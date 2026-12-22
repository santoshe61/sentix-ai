import { createHash } from "node:crypto";
import type { Store } from "@sentix-ai/types";

/**
 * Who a conversation belongs to, for both the LLM server and the guided server (S4). A
 * conversation id alone is not a credential: anyone who learns one could otherwise read the
 * stored history of that conversation or resume its turns. When `verifyAuth` is configured, the
 * first verified user to speak in a conversation becomes its owner, and nobody else may use it.
 *
 * This file imports only `node:crypto` and types, so the guided entry point can use it without
 * pulling in the AI SDK.
 */

/**
 * Derives a stable key identifying the verified user a conversation belongs to. Prefers an
 * `id`/`userId`/`sub`/`uid` field of the user object; otherwise hashes the whole value (with
 * keys sorted, so property order does not matter). For the binding to hold across turns the
 * consumer's `verifyAuth` should return a user object with a stable id: a user object holding
 * volatile data (a token expiry, a "last seen" time) and no id would look like a different
 * user each turn.
 *
 * @param authUser Whatever `verifyAuth` returned, or `undefined`/`null` for anonymous.
 * @returns A short opaque key, or `null` when there is no user.
 */
export function deriveUserBindingKey(authUser: unknown): string | null {
  if (authUser === undefined || authUser === null) return null;
  if (typeof authUser === "object") {
    const record = authUser as Record<string, unknown>;
    for (const field of ["id", "userId", "sub", "uid"]) {
      const value = record[field];
      if (typeof value === "string" || typeof value === "number") return `id:${String(value)}`;
    }
  }
  return `h:${createHash("sha256").update(stableStringify(authUser)).digest("hex")}`;
}

/** JSON.stringify with object keys sorted, so equal values always produce equal text. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/** How long an owner record lives after it was last used: 30 days, refreshed on every turn. */
const OWNER_TTL_SECONDS = 30 * 24 * 60 * 60;

const ownerKey = (conversationId: string): string => `owner:${conversationId}`;

/**
 * Applies the ownership rule for one turn, and records the owner on first use.
 *
 *  - A conversation with no owner record is open. If the caller is a verified user they become
 *    its owner; an anonymous caller leaves it open (and a user who logs in later takes it).
 *  - A conversation with an owner is usable only by that user. Another user, or an anonymous
 *    caller (for example after logging out), is refused.
 *
 * Only meaningful when `verifyAuth` is configured; without it every caller is anonymous and
 * nothing is ever recorded.
 *
 * @returns `true` when the caller may use the conversation.
 */
export async function claimConversation(store: Store, conversationId: string, authUser: unknown): Promise<boolean> {
  const caller = deriveUserBindingKey(authUser);
  const owner = await store.get(ownerKey(conversationId));
  if (typeof owner === "string") {
    if (owner !== caller) return false;
    await store.set(ownerKey(conversationId), owner, OWNER_TTL_SECONDS); // keep the record alive while in use
    return true;
  }
  if (caller !== null) await store.set(ownerKey(conversationId), caller, OWNER_TTL_SECONDS);
  return true;
}

/**
 * Read-only version of `claimConversation`, for resuming a turn: answers whether the caller may
 * see the conversation without ever creating an owner record.
 */
export async function mayUseConversation(store: Store, conversationId: string, authUser: unknown): Promise<boolean> {
  const owner = await store.get(ownerKey(conversationId));
  if (typeof owner !== "string") return true;
  return owner === deriveUserBindingKey(authUser);
}
