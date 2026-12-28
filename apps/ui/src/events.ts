import type { WidgetEventMap, WidgetEventName } from "@sentix-ai/types";

/**
 * Backs `chatbot.on`/`off`/`emit` from the `ChatbotWidget` contract (`widget-api.ts`). A small
 * hand-written pub/sub rather than a package — Node/the DOM don't ship a typed, browser-safe
 * event emitter, and the one this widget needs is a dozen lines, so a dependency would outweigh
 * the code it replaces. Per CLAUDE.md → "almost no external dependencies".
 *
 * Kept generic over `WidgetEventMap` (not `@sentix-ai/protocol`'s wire-level `ChatEvent`) — this
 * is deliberately the widget-facing surface a host page's `on()` listener receives, distinct
 * from the internal transport event stream (see `widget-events.ts`'s own doc comment).
 */
export class WidgetEventBus {
  /** One listener array per event name, created lazily on first `on()` call for that event. */
  private readonly listeners: {
    [K in WidgetEventName]?: Array<(payload: WidgetEventMap[K]) => void>;
  } = {};

  /**
   * Registers `listener` to run every time `event` is emitted, until a matching `off()` call.
   * @param event - One of the fixed `WidgetEventName` keys (`TextEvent`, `FormEvent`, ...).
   * @param listener - Called with that event's payload shape, typed by `K`.
   */
  on<K extends WidgetEventName>(event: K, listener: (payload: WidgetEventMap[K]) => void): void {
    const list = this.listeners[event] ?? (this.listeners[event] = []);
    // TypeScript can't prove `list`'s element type matches `listener` here — indexing a mapped
    // type by a generic key `K` collapses to a type it can't relate back to `K` itself, a known
    // limitation of generic mapped-type indexing, not a real type hole: `event`/`listener` are
    // tied together by the caller's own `K`, so this cast is safe.
    (list as Array<(payload: WidgetEventMap[K]) => void>).push(listener);
  }

  /**
   * Removes a previously-registered listener. Matching is by reference equality (same function
   * identity passed to `on()`) — an anonymous arrow function passed to `on()` can never be
   * removed by a *different* anonymous arrow function, same contract as `EventTarget.removeEventListener`.
   * @param event - The event name the listener was registered under.
   * @param listener - The exact function reference to remove.
   */
  off<K extends WidgetEventName>(event: K, listener: (payload: WidgetEventMap[K]) => void): void {
    const list = this.listeners[event];
    if (!list) return;
    const index = list.indexOf(listener);
    if (index !== -1) list.splice(index, 1);
  }

  /**
   * Synchronously invokes every listener registered for `event`, in registration order.
   * @param event - The event name to fire.
   * @param payload - The payload passed to each listener; shape is enforced at the call site by
   *   `WidgetEventMap[K]`.
   */
  emit<K extends WidgetEventName>(event: K, payload: WidgetEventMap[K]): void {
    const list = this.listeners[event];
    if (!list) return;
    // Copy before iterating: a listener that calls off() on itself (or another listener) for
    // this same event, mid-emit, must not skip or corrupt the remaining iteration.
    for (const fn of [...list]) fn(payload);
  }

  /**
   * Like `emit`, but every listener runs in its own try/catch: one that throws is logged and the
   * rest still run. Synchronous (listeners are not awaited). Used where a broken host listener must
   * never stop the widget from doing its normal work or starve the listeners after it: the
   * `LinkEvent` and `SignalEvent` events.
   *
   * @param event The event name to fire.
   * @param payload The payload handed (by reference) to every listener in turn.
   */
  emitIsolated<K extends WidgetEventName>(event: K, payload: WidgetEventMap[K]): void {
    const list = this.listeners[event];
    if (!list) return;
    for (const fn of [...list]) {
      try {
        fn(payload);
      } catch (error) {
        console.error(`[chatbot] a "${event}" listener failed and was skipped:`, error);
      }
    }
  }

  /**
   * Like `emit`, but waits for each listener, one after the other in registration order, so a
   * listener may be `async` and may change the payload object before the next listener (and the
   * caller) sees it. Used for the one event whose listeners are allowed to change what happens
   * next: `FormEvent`'s `"answered"` stage.
   *
   * A listener that throws or rejects is logged and skipped: a broken host handler must never
   * stop a visitor's answer from being sent, it just does not get to change it.
   * @param event - The event name to fire.
   * @param payload - The payload object handed (by reference) to every listener in turn.
   */
  async emitAwaited<K extends WidgetEventName>(event: K, payload: WidgetEventMap[K]): Promise<void> {
    const list = this.listeners[event];
    if (!list) return;
    for (const fn of [...list]) {
      try {
        await fn(payload);
      } catch (error) {
        console.error(`[chatbot] a "${event}" listener failed and was skipped:`, error);
      }
    }
  }

  /**
   * Drops every registered listener for every event. Called from `ChatbotWidget.destroy()` — see
   * the design doc → "## Method surface": destroy() must "clear listeners/state" so a
   * host page that destroys and re-mounts the same widget instance (common in SPA
   * mount/unmount cycles) doesn't keep the previous mount's listeners firing on the new one.
   */
  clear(): void {
    for (const key of Object.keys(this.listeners) as WidgetEventName[]) {
      delete this.listeners[key];
    }
  }
}
