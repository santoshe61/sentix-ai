import type { ChatError, ChatStreamMessage, ResumeRequest, ResumeResponse } from "@sentix-ai/protocol";
import type { Store, VerifyAuth } from "@sentix-ai/types";
import { mayUseConversation } from "../auth/user-binding.js";

/** Generous enough to cover a realistic reconnect window without holding a turn's full event
 *  history indefinitely — this is short-lived execution state (the design doc → "##
 *  Turn lifecycle": "resume state is short-lived execution state ... it is not conversation
 *  history"), not something `Store`'s TTL semantics are wrong for. */
const RESUME_TTL_SECONDS = 60 * 15;

interface ResumeRecord {
  conversationId: string;
  state: "running" | "completed" | "failed";
  events: ChatStreamMessage[];
  error?: ChatError;
}

const resumeKey = (turnId: string): string => `resume:${turnId}`;

/**
 * Serializes `recordEvent` calls per `turnId` — the caller (`wrapEmitWithResumeRecording`)
 * deliberately doesn't await recording (see its own doc comment: never block the live stream on
 * it), which means back-to-back events for the same turn would otherwise race: two concurrent
 * `store.get` → mutate → `store.set` read-modify-write cycles on the same key silently lose
 * whichever one wins first, dropping an event from the recorded history. Chaining each new
 * write onto the previous one's promise (keyed by `turnId`, cleared once a turn reaches a
 * terminal state) keeps every write's read seeing the *previous* write's result, regardless of
 * whether the caller awaits.
 */
const pendingWrites = new Map<string, Promise<void>>();

/**
 * Wraps a turn's real `emitMessage` callback so every event it forwards is also appended to
 * `Store`-held resume state, keyed by `turnId` — this is what makes `handleResumeRequest` able
 * to answer "what happened on this turn" after a client reconnects mid-stream. The critical
 * edge case this closes: a client that disconnects after a tool already ran but before it saw
 * `tool_result` reconnects to a `running`/`completed` record that already has that event in it,
 * rather than the turn silently re-running the tool a second time.
 */
export function wrapEmitWithResumeRecording(
  store: Store,
  conversationId: string,
  emitMessage: (message: ChatStreamMessage) => void,
): (message: ChatStreamMessage) => void {
  return (message: ChatStreamMessage) => {
    emitMessage(message);
    // Recording is fire-and-forget from the stream's point of view — a failure to persist
    // resume state must never block or fail the live stream itself, only degrade resume. Still
    // serialized against other recordings for the same turnId — see `pendingWrites`.
    const turnId = message.turnId;
    const previous = pendingWrites.get(turnId) ?? Promise.resolve();
    const next = previous.then(() => recordEvent(store, conversationId, message)).catch(() => {});
    pendingWrites.set(turnId, next);
    if (message.event.type === "done") {
      void next.then(() => {
        if (pendingWrites.get(turnId) === next) pendingWrites.delete(turnId);
      });
    }
  };
}

async function recordEvent(store: Store, conversationId: string, message: ChatStreamMessage): Promise<void> {
  // Signals are live-only notifications ("at most once", see `SignalEvent`): replaying one on a
  // reconnect would run a host's handler a second time (a logout, a language switch, a counter).
  // The turn's record still advances normally for every other event.
  if (message.event.type === "signal") return;
  const existing = (await store.get(resumeKey(message.turnId))) as ResumeRecord | undefined;
  const record: ResumeRecord = existing ?? { conversationId, state: "running", events: [] };
  record.events.push(message);
  if (message.event.type === "error") record.error = message.event.error;
  if (message.event.type === "done") record.state = record.error ? "failed" : "completed";
  await store.set(resumeKey(message.turnId), record, RESUME_TTL_SECONDS);
}

/**
 * Answers a `ResumeRequest`. **Authenticated and authorized exactly like the original turn —
 * never assumed still valid** (the design doc's explicit rule): re-runs `verifyAuth`
 * fresh against `request.token` rather than trusting whatever connection originally started the
 * turn. `expired` covers both "this turnId never existed" and "its resume record's TTL elapsed"
 * — from the client's perspective those are indistinguishable and equally non-retryable.
 *
 * Same rule as a turn (B2, S4): a `null` from `verifyAuth` is an anonymous caller, who may resume
 * a turn of an anonymous conversation. Once a conversation has an owner (the first verified user
 * to speak in it), only that user may resume its turns; anyone else, anonymous callers included,
 * gets `expired` (no dedicated "unauthorized" state: it must not hint that another token would
 * work).
 */
export async function handleResumeRequest<TAuthUser>(
  store: Store,
  verifyAuth: VerifyAuth<TAuthUser> | undefined,
  request: ResumeRequest,
  /**
   * Decides whether the (possibly anonymous) caller may see this conversation. Defaults to the
   * shared `owner:` record rule used by the LLM server. The guided server passes its own, because
   * it keeps the owner inside its conversation state instead.
   */
  mayResume: (conversationId: string, authUser: TAuthUser | null | undefined) => Promise<boolean> = (conversationId, authUser) =>
    mayUseConversation(store, conversationId, authUser),
): Promise<ResumeResponse> {
  const record = (await store.get(resumeKey(request.turnId))) as ResumeRecord | undefined;
  if (!record) return { state: "expired" };

  if (verifyAuth) {
    const authUser = await verifyAuth(request.token, { conversationId: record.conversationId });
    if (!(await mayResume(record.conversationId, authUser))) return { state: "expired" };
  }

  if (record.state === "failed") return { state: "failed", error: record.error };
  return { state: record.state, events: record.events };
}

/**
 * Builds the `authorizeCancel` check for `POST /chat/:turnId/cancel` (B7): the same rule as
 * resume. With no `verifyAuth` anyone holding the turn id may cancel; with one, the caller's
 * `token` is verified fresh and must be allowed to use the turn's conversation. A `verifyAuth`
 * that throws counts as "not allowed" (a cancel must never surface an error or hint at which
 * tokens work).
 *
 * @param store - Holds the `owner:` records.
 * @param verifyAuth - The deployment's `verifyAuth`, if any.
 * @param mayCancel - Overrides the ownership rule (the guided server keeps owners in its own state).
 * @returns The callback the mounted adapter calls with the running turn's conversation id and the
 *   token from the request body.
 */
export function createCancelAuthorizer<TAuthUser>(
  store: Store,
  verifyAuth: VerifyAuth<TAuthUser> | undefined,
  mayCancel: (conversationId: string, authUser: TAuthUser | null | undefined) => Promise<boolean> = (conversationId, authUser) =>
    mayUseConversation(store, conversationId, authUser),
): (conversationId: string, token: unknown) => Promise<boolean> {
  return async (conversationId, token) => {
    if (!verifyAuth) return true;
    try {
      const authUser = await verifyAuth(token, { conversationId });
      return await mayCancel(conversationId, authUser);
    } catch {
      return false;
    }
  };
}
