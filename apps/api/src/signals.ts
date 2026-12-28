import { SIGNAL_AUTH, signalProblem } from "@sentix-ai/protocol";
import type { SignalEvent } from "@sentix-ai/protocol";

/** Most signals one flow result or one tool result may send. A notification channel, not a stream. */
export const MAX_SIGNALS_PER_RESULT = 10;

/**
 * Turns the `signals` a guided flow's `ActionResult` or a tool's output declared into the
 * `SignalEvent`s to send. Never throws: a malformed entry (bad name, a payload that is not plain
 * JSON, too deep or too large) is dropped and logged, because a bad notification must never break
 * the conversation that produced it.
 *
 * @param signals The raw value from the flow or tool. Anything that is not an array is ignored.
 * @param origin Where it came from, only used in the log line (`"flow"` or the tool's name).
 * @returns The valid signals, in order, at most `MAX_SIGNALS_PER_RESULT`.
 */
export function toSignalEvents(signals: unknown, origin: string): SignalEvent[] {
  if (signals === undefined || signals === null) return [];
  if (!Array.isArray(signals)) {
    console.warn(`[chatbot] ${origin}: "signals" must be an array; ignored.`);
    return [];
  }
  const events: SignalEvent[] = [];
  for (const entry of signals) {
    if (events.length >= MAX_SIGNALS_PER_RESULT) {
      console.warn(`[chatbot] ${origin}: more than ${MAX_SIGNALS_PER_RESULT} signals; the rest are dropped.`);
      break;
    }
    const candidate = entry as { name?: unknown; payload?: unknown } | null;
    const problem = typeof candidate === "object" && candidate !== null ? signalProblem(candidate.name, candidate.payload) : "not an object";
    if (problem !== null) {
      console.warn(`[chatbot] ${origin}: a signal was dropped (${problem}).`);
      continue;
    }
    const { name, payload } = candidate as { name: string; payload?: unknown };
    events.push(payload === undefined ? { type: "signal", name } : { type: "signal", name, payload });
  }
  return events;
}

/**
 * Whether the client sent a real token (as opposed to nothing, an empty string or `null`).
 * Used to tell "an anonymous visitor" (no token, nothing to say) from "a token that did not
 * verify" (the page should be told the user is signed out).
 *
 * @param token The `token` field of the request.
 * @returns `true` when there is something that could have been a credential.
 */
export function hasToken(token: unknown): boolean {
  return token !== undefined && token !== null && token !== "";
}

/**
 * The signal sent when the client presented a token that `verifyAuth` did not accept (expired,
 * revoked or invalid): the built-in `sentix.auth` with `isAuth: false`. A widget whose host
 * listed `sentix.auth` in `features.signals.builtIn` clears its token and shows the signed-out
 * state; any host can also listen for it and redirect to a login page.
 */
export function tokenRejectedSignal(): SignalEvent {
  return { type: "signal", name: SIGNAL_AUTH, payload: { isAuth: false } };
}
