import type { RatingRequest, RatingSubmission } from "@sentix-ai/protocol";
import type { StorageAdaptor, Store, VerifyAuth } from "@sentix-ai/types";
import { authzError, validationError } from "../errors/chat-error.js";
import { mayUseConversation } from "../auth/user-binding.js";
import { ServerEventBus } from "../server-event-bus.js";

/** Longest conversation id accepted; real ids are UUIDs, this only stops absurd input. */
const MAX_CONVERSATION_ID_LENGTH = 200;
/** Longest free-text feedback accepted, in characters. */
export const MAX_FEEDBACK_LENGTH = 2000;

/**
 * Checks the shape of a `POST /chat/rating` body (S5). The route used to cast whatever JSON
 * arrived to `RatingSubmission`, so a score of `"banana"` or a 10 MB feedback string went straight
 * to the storage adaptor and the `rating` event.
 *
 * Unknown fields are dropped, not forwarded.
 *
 * @param raw The parsed JSON body.
 * @returns The cleaned request, or the reason it was refused (safe to show to the caller).
 */
export function parseRatingRequest(raw: unknown): { ok: true; request: RatingRequest } | { ok: false; reason: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, reason: "The rating must be a JSON object." };
  const body = raw as Record<string, unknown>;

  const { conversationId, score, feedback } = body;
  if (typeof conversationId !== "string" || conversationId.length === 0 || conversationId.length > MAX_CONVERSATION_ID_LENGTH) {
    return { ok: false, reason: "conversationId must be a non-empty string." };
  }
  if (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5) {
    return { ok: false, reason: "score must be a whole number from 1 to 5." };
  }
  if (feedback !== undefined && (typeof feedback !== "string" || feedback.length > MAX_FEEDBACK_LENGTH)) {
    return { ok: false, reason: `feedback must be text of at most ${MAX_FEEDBACK_LENGTH} characters.` };
  }

  return {
    ok: true,
    request: {
      conversationId,
      score: score as RatingSubmission["score"],
      ...(feedback !== undefined ? { feedback } : {}),
      ...(body.token !== undefined ? { token: body.token } : {}),
    },
  };
}

/**
 * Decides whether a rating may be recorded (S5). Throws a `ChatRuntimeError` when not.
 *
 *  - The conversation must be known to the server (it has had at least one turn). Otherwise
 *    anyone could write feedback rows for ids that never existed.
 *  - If the conversation belongs to a verified user, the caller must be that user. The caller
 *    proves it with the `token` in the request, checked with `verifyAuth` like a turn.
 *
 * @param store The shared `Store` (conversation records live there).
 * @param verifyAuth The server's `verifyAuth`, if configured.
 * @param request The validated rating request.
 * @param mayRate Decides ownership. Defaults to the shared `owner:` record rule; the guided server
 *   passes its own because it keeps the owner in its conversation state.
 */
export async function authorizeRating<TAuthUser>(
  store: Store,
  verifyAuth: VerifyAuth<TAuthUser> | undefined,
  request: RatingRequest,
  mayRate: (conversationId: string, authUser: TAuthUser | null | undefined) => Promise<boolean> = (conversationId, authUser) =>
    mayUseConversation(store, conversationId, authUser),
): Promise<void> {
  // `turnSequence:` is written by the first turn of every conversation, in both server kinds.
  const known = await store.get(`turnSequence:${request.conversationId}`);
  if (typeof known !== "number") {
    throw validationError("unknown_conversation", "That conversation was not found.");
  }
  if (verifyAuth) {
    const authUser = await verifyAuth(request.token, { conversationId: request.conversationId });
    if (!(await mayRate(request.conversationId, authUser))) {
      throw authzError("conversation_not_available", "That conversation is not available.");
    }
  }
}

/**
 * Handles one `RatingSubmission`. Event-only by default (the design doc → "## Rating &
 * conversation close": "no framework storage ... whether the customer's backend records it is
 * entirely their own listener's decision") — always emits the `rating` server event regardless
 * of configuration; additionally persists via `storageAdaptor.saveFeedback` when one is
 * configured, since that's the opt-in persistence path `StorageAdaptor`'s Feedback scope exists
 * for. Validation and authorization happen before this, in `parseRatingRequest` and
 * `authorizeRating`.
 */
export async function handleRating(
  storageAdaptor: StorageAdaptor | undefined,
  events: ServerEventBus,
  submission: RatingSubmission,
): Promise<void> {
  if (storageAdaptor) {
    await storageAdaptor.saveFeedback(submission);
  }
  events.emit("rating", {
    conversationId: submission.conversationId,
    score: submission.score,
    feedback: submission.feedback,
  });
}
