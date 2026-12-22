import type { ConversationId } from "@sentix-ai/protocol";

/**
 * Optional. Runs once per turn if configured, producing a snapshot — not re-checked per tool
 * call, so a tool needing a live guarantee re-verifies token itself (see ToolExecutionContext).
 *
 * Return `null` for "no valid user" (no token, an expired token): the caller is treated as an
 * anonymous visitor and the turn goes on with `authUser` undefined. It is NOT a rejection, so a
 * visitor can chat in order to log in; tools that declare `requiresAuth` (and guided nodes that
 * set `requiresAuth`) are what refuse anonymous callers. Throw only for a real failure (your
 * identity service is down), which fails the turn.
 *
 * When `verifyAuth` is configured, a conversation is bound to the first verified user who speaks
 * in it: another user, or an anonymous caller, cannot continue or resume it. Return a user object
 * with a stable `id` (or `userId`, `sub`, `uid`) so the binding holds across turns.
 */
export type VerifyAuth<TAuthUser = unknown> = (
  token: unknown,
  context: { conversationId: ConversationId },
) => Promise<TAuthUser | null>;
