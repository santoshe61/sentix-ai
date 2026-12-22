import type { ChatbotConfigOptions } from "./widget-config.js";
import type { WidgetEventMap, WidgetEventName } from "./widget-events.js";

/**
 * Named so nothing is ambiguous the way a single `close()` was: `closeWindow` only hides the
 * popup (floating mode only, no meaning in embedded), `endConversation` ends the chat and
 * triggers rating, `destroy` fully tears the widget down (needed for SPA mount/unmount).
 */
export interface ChatbotWidget {
  init(configOverride?: Partial<ChatbotConfigOptions>): void;
  mount(selector: string): void;
  destroy(): void;

  openWindow(): void;
  closeWindow(): void;
  toggleWindow(): void;

  setMode(mode: "floating" | "embedded"): void;
  /** Not sugar over setMode — a temporary overlay available from either floating or embedded,
   *  layering on top of whichever mode was active, not a third mode value. */
  enterFullscreen(): void;
  exitFullscreen(): void;

  endConversation(): void;
  /** Issues a new conversationId, aborts any in-flight turn, resets agent identity/state to
   *  config defaults. Does not touch auth. */
  resetConversation(): void;

  /** Opaque, unverified by us — any shape: string, number, object, array. null clears it. */
  setAuth(token: unknown): void;

  setAgentIdentity(identity: { name: string; avatar?: string; type: "bot" | "human" }): void;
  setAgentState(state: { label: string; icon?: string }): void;

  /**
   * true: immediate + concurrent, exempt from lockInputOnceUserResponded, marked
   * source: "programmatic" so it isn't mistaken for something the user typed.
   * false/omitted: deferred, folded into the next real turn's transcript.
   * null: not a conversation message at all — a system notice (e.g. agent-identity change,
   * "connection lost"), never sent to the backend, ever.
   */
  sendMessage(message: string, ccToBackend?: true | false | null): void;

  on<K extends WidgetEventName>(event: K, listener: (payload: WidgetEventMap[K]) => void): void;
  off<K extends WidgetEventName>(event: K, listener: (payload: WidgetEventMap[K]) => void): void;
  emit<K extends WidgetEventName>(event: K, payload: WidgetEventMap[K]): void;
}
