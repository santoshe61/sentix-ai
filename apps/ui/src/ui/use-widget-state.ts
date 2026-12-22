import { useEffect, useState } from "preact/hooks";
import type { WidgetState, WidgetStore } from "../state.js";

/**
 * Subscribes a component to `store`, re-rendering it on every `setState` call. Hand-written
 * instead of pulling in `preact/compat`'s `useSyncExternalStore` shim — Preact core (the one
 * dependency CLAUDE.md already pre-approves) doesn't ship it, and the subscribe/read pattern
 * below is the entire implementation such a shim would provide for this single-consumer case.
 *
 * @param store - The `WidgetStore` instance for this widget (one per `ChatbotWidgetImpl`).
 * @returns The current `WidgetState`, updated on every store change for the lifetime of the
 *   calling component.
 */
export function useWidgetState(store: WidgetStore): WidgetState {
  const [state, setState] = useState(store.getState());
  useEffect(() => {
    // The store may have changed between this component's first render and this effect running
    // (React/Preact's usual mount-timing gap) — resync once on mount, then stay subscribed.
    setState(store.getState());
    return store.subscribe(() => setState(store.getState()));
  }, [store]);
  return state;
}
