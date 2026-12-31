import type { SentixConfigOptions } from "./widget-config.js";
import type { WidgetEventMap, WidgetEventName } from "./widget-events.js";

/** Options for `SentixWidget.reInit`. */
export interface ReInitOptions {
  /** Build the config from the defaults plus `configOverride` instead of layering it on the
   *  current config. Use it to switch to a completely different setup. Default `false`. */
  replaceConfig?: boolean;
  /** Keep the current conversation (id and transcript) and only apply the config and repaint.
   *  Default `false`. */
  keepConversation?: boolean;
}

/** Options for `SentixWidget.destroy`. */
export interface DestroyOptions {
  /** Keep the listeners added with `on()`, so a later `mount()` needs no re-registering.
   *  Default `false`: they are removed. */
  keepListeners?: boolean;
  /** Also discard the conversation, so a later `mount()` starts a new chat. Default `false`. */
  resetConversation?: boolean;
}

/**
 * Named so nothing is ambiguous the way a single `close()` was: `closeWindow` only hides the
 * popup (floating mode only, no meaning in embedded), `endConversation` ends the chat and
 * triggers rating, `destroy` fully tears the widget down (needed for SPA mount/unmount).
 */
export interface SentixWidget {
  /**
   * Deep-merges `configOverride` into the current config and mounts the widget if it is not
   * mounted yet. On a widget that is already running it also repaints it (new `i18n.strings`,
   * `appearance`, identity, ...) without touching the conversation or the host's listeners.
   * Changing `connection.apiUrl` switches the transport for later turns.
   */
  init(configOverride?: Partial<SentixConfigOptions>): void;
  /**
   * Starts over with a fresh conversation: aborts turns in flight, applies `configOverride`,
   * issues a new conversation id (auth is kept) and repaints. Mount point and `on()` listeners
   * stay. Mounts the widget if it was destroyed. See `ReInitOptions`.
   */
  reInit(configOverride?: Partial<SentixConfigOptions>, options?: ReInitOptions): void;
  mount(selector: string): void;
  /** Tears the widget down and removes it from the page. See `DestroyOptions`. */
  destroy(options?: DestroyOptions): void;
  /** True while the widget is rendered in the page (between `mount()`/`init()` and `destroy()`). */
  isMounted(): boolean;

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
