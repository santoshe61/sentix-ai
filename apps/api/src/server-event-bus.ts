import type { ServerEventMap } from "@sentix-ai/types";

/**
 * Backs `ChatbotServer.on`/`off` (`packages/types/src/backend-config.ts`) — the backend-runtime
 * counterpart to `apps/ui/src/events.ts`'s `WidgetEventBus`. Same reasoning for being
 * hand-written rather than `node:events`' `EventEmitter`: a dozen lines, typed against
 * `ServerEventMap` specifically, no need for `EventEmitter`'s broader (untyped, error-throwing,
 * max-listener-warning) surface. Per `CLAUDE.md` → "almost no external dependencies" — this
 * isn't an external dependency, but the same minimalism applies to reaching for Node's own
 * heavier built-in when a typed dozen-line version is simpler to reason about.
 */
export class ServerEventBus {
  private readonly listeners: {
    [K in keyof ServerEventMap]?: Array<(payload: ServerEventMap[K]) => void>;
  } = {};

  on<K extends keyof ServerEventMap>(event: K, listener: (payload: ServerEventMap[K]) => void): void {
    const list = this.listeners[event] ?? (this.listeners[event] = []);
    (list as Array<(payload: ServerEventMap[K]) => void>).push(listener);
  }

  off<K extends keyof ServerEventMap>(event: K, listener: (payload: ServerEventMap[K]) => void): void {
    const list = this.listeners[event];
    if (!list) return;
    const index = list.indexOf(listener);
    if (index !== -1) list.splice(index, 1);
  }

  emit<K extends keyof ServerEventMap>(event: K, payload: ServerEventMap[K]): void {
    const list = this.listeners[event];
    if (!list) return;
    for (const fn of [...list]) {
      try {
        fn(payload);
      } catch (caught) {
        // A customer's own listener throwing must never affect the turn it's observing — these
        // events (llmCall/toolCall especially) fire from inside the turn pipeline itself, not
        // after it's safely finished, so an unguarded listener exception here would corrupt
        // unrelated control flow it has no business touching (e.g. moderation.ts's own
        // fail-open catch around its `classify` call would misread a listener's exception as
        // "the classifier call itself failed" and silently skip moderation — a real bug this
        // guard exists specifically to prevent). Same "observability must never gate the thing
        // it's observing" principle this file's own class doc comment already implies by
        // existing as a separate, optional surface from the turn pipeline's real control flow.
        console.error(`[chatbot] Server event listener for "${String(event)}" threw:`, caught);
      }
    }
  }
}
