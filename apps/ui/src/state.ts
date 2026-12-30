import type { UiBlock } from "@sentix-ai/protocol";

/**
 * One renderable item in the on-screen message list. Distinct from `@sentix-ai/protocol`'s wire
 * `ChatEvent`/`TranscriptEntry` types — those describe what crosses the network; this describes
 * what `MessageList` actually draws, including widget-only concepts (a `system_notice` divider,
 * a `rating_prompt`) that never touch the protocol.
 */
export type TranscriptItem =
  | { id: string; kind: "system_notice"; text: string }
  | { id: string; kind: "agent_text"; content: string; hint?: string }
  | { id: string; kind: "user_text"; content: string }
  /** A transient "Searching…"/"Typing…" row — see `StatusEvent` in envelope.ts. Removed from
   *  the transcript once the next real event for this turn arrives, never left dangling. */
  | { id: string; kind: "status"; label: string; icon?: string }
  /**
   * An interactive `ui` block from the agent (a question form, an options picker, a download
   * card, or an unrecognized future kind). `answer` is filled in once the user responds, and
   * `locked` always flips to `true` in the same update — unconditionally, not gated by
   * `features.lockInputOnceUserResponded` (that flag is about the free-text composer only, see
   * its doc comment in `widget-config.ts`). Once `locked`, the block renders read-only.
   */
  | { id: string; kind: "ui_block"; block: UiBlock; answer?: unknown; locked: boolean }
  /**
   * An `error` event shown as an agent bubble. `retryable` mirrors `ChatError.retryable` and
   * decides whether a "try again" button is offered; the widget clears it on every item as soon
   * as any new turn starts, so only the latest error can ever be retried.
   */
  | { id: string; kind: "error"; message: string; retryable: boolean };

/** Everything `App.tsx` and its children need to render one widget instance. Owned by
 *  `WidgetStore`; components only ever read it via `useWidgetState`, never mutate it directly. */
export interface WidgetState {
  /** Floating-mode popup visibility. Meaningless in embedded mode (always effectively open). */
  windowOpen: boolean;
  mode: "floating" | "embedded";
  /** A layerable overlay, not a third `mode` value — see `enterFullscreen` on `SentixWidget`. */
  fullscreen: boolean;
  agentIdentity: { name: string; avatar?: string; type: "bot" | "human" };
  agentState?: { label: string; icon?: string };
  /** Client-side claim only — reflects `setAuth(token)` having been called with a non-null
   *  value, not a server-verified fact. See `SignalEvent`'s doc comment (built-in `sentix.auth`). */
  isAuth: boolean;
  conversationId: string;
  /** The turn currently awaiting a response, or `null` between turns. */
  activeTurnId: string | null;
  /** True while the free-text composer is disabled — set after the user sends a message, only
   *  when `features.lockInputOnceUserResponded` is not explicitly `false`, cleared on that
   *  turn's `done` event. Composer-only; has no bearing on `ui_block.locked` above. */
  composerLocked: boolean;
  transcript: TranscriptItem[];
  /** Set by `endConversation()` — swaps the composer for the rating prompt. */
  ended: boolean;
  ratingSubmitted: boolean;
  /** True while the header's "end chat" confirm/warning overlay is showing — set by
   *  `requestEndConversationFromUi()`, cleared by either confirming (which then calls the real
   *  `endConversation()`) or cancelling. Never set by the public `endConversation()` API itself
   *  — a host page calling that programmatically has already decided, it doesn't get
   *  re-confirmed. See `features.confirmBeforeEndingChat` on `SentixConfigOptions`. */
  confirmingEndChat: boolean;
  /** True while the "Hide popup / End chat" choice, opened by the header's close button, shows. */
  closePrompting: boolean;
  /**
   * The server-authoritative input-length limit (`GuardrailsConfig.executionLimits.
   * maxUserInputTokens`), fetched once via `transport/handshake-client.ts`'s `fetchHandshake` —
   * not a `SentixConfigOptions` field, deliberately: duplicating this in widget config would
   * risk silently drifting out of sync with what the backend actually enforces. Starts at
   * `FALLBACK_HANDSHAKE_INFO.maxUserInputTokens` (the same conservative default the backend
   * itself falls back to) and is updated once the handshake resolves — see
   * `SentixWidgetImpl`'s constructor. Session-level, not per-conversation: unlike the rest of
   * this state, `resetConversation()` carries this value forward rather than resetting it —
   * there's no reason to re-fetch it just because the conversation restarted.
   */
  maxUserInputTokens: number;
}

/**
 * Minimal observable store: holds one `WidgetState`, notifies subscribers on change. Not Redux
 * or a signals library — the state shape is small and owned by exactly one widget instance, so
 * a general-purpose state-management package would be dependency weight with no matching
 * benefit. Per CLAUDE.md → "almost no external dependencies". `useWidgetState` (in
 * `ui/use-widget-state.ts`) is the only intended way components read this.
 */
export class WidgetStore {
  private state: WidgetState;
  private readonly subscribers = new Set<() => void>();

  constructor(initialState: WidgetState) {
    this.state = initialState;
  }

  /** Current state snapshot. Safe to hold a reference to — a new object replaces it wholesale
   *  on every `setState` call, this method never mutates the object callers already have. */
  getState(): WidgetState {
    return this.state;
  }

  /**
   * Applies a partial update and notifies every subscriber. Accepts either a plain patch object
   * or an updater function (needed when the new value depends on the current one, e.g.
   * appending to `transcript` — avoids a stale-closure bug if two updates land in the same
   * tick).
   * @param patch - Either fields to merge into the current state, or a function that receives
   *   the current state and returns the fields to merge.
   */
  setState(patch: Partial<WidgetState> | ((state: WidgetState) => Partial<WidgetState>)): void {
    const resolved = typeof patch === "function" ? patch(this.state) : patch;
    this.state = { ...this.state, ...resolved };
    for (const fn of this.subscribers) fn();
  }

  /**
   * Registers a callback to run after every `setState`. Returns an unsubscribe function —
   * matches the convention `useEffect` cleanup functions expect, so `ui/use-widget-state.ts`
   * can pass this straight through.
   * @param fn - Called with no arguments; read `getState()` inside it for the new value.
   */
  subscribe(fn: () => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }
}

/** The block kinds that ask the user a question and wait for the answer. Anything else
 *  (`download_artifact`, `link_button`, an unknown future kind) is an offer or a notice that
 *  nothing can "answer", so it must never count as pending (B6: an unknown kind used to lock the
 *  composer for good). */
const QUESTION_BLOCK_KINDS = new Set(["text_input", "options", "attachment_request", "location_request", "form"]);

/**
 * True when the widget can show `block` as something to answer. Every question kind can, except a
 * `form` with no `fields` (one that only has a WhatsApp `flowId`): the web has nothing to draw for
 * it, so it must not lock the composer behind a question nobody can answer here.
 */
function isAnswerableHere(block: { kind: string }): boolean {
  if (!QUESTION_BLOCK_KINDS.has(block.kind)) return false;
  if (block.kind !== "form") return true;
  const fields = (block as { fields?: unknown }).fields;
  return Array.isArray(fields) && fields.length > 0;
}

/**
 * True while any agent-posed question block (`text_input`, `options`, `attachment_request`,
 * `location_request`, `form`) is still unanswered. Offers such as `download_artifact` and `link_button`, and any unrecognized
 * future kind, are deliberately not counted. Backs
 * `features.lockInputOnFormRequest`: the composer stays disabled while this is true, so a
 * user can't type past a pending question and silently skip whatever client-side validation
 * (`min`/`max`/`pattern`, the exact `options` list, ...) it carried.
 *
 * Deliberately checks the *whole* transcript, not just the latest item — but in practice this
 * only ever needs to find at most one pending block: once the composer starts disabling itself
 * on an unanswered block, the conversation can't advance to a *new* one without answering the
 * current one first, so there's never more than one stale, older, still-unanswered block hiding
 * earlier in the history for this to need to reconcile.
 */
export function hasPendingForm(transcript: TranscriptItem[]): boolean {
  return transcript.some(
    (item) => item.kind === "ui_block" && !item.locked && isAnswerableHere(item.block),
  );
}

/** Fresh `WidgetState` for a new conversation — used both at widget construction and by
 *  `resetConversation()`, which is exactly "start over with a new conversationId". */
export function createInitialState(
  conversationId: string,
  agentIdentity: WidgetState["agentIdentity"],
  mode: "floating" | "embedded",
  autoOpen: boolean,
  maxUserInputTokens: number,
): WidgetState {
  return {
    windowOpen: autoOpen,
    mode,
    fullscreen: false,
    agentIdentity,
    agentState: undefined,
    isAuth: false,
    conversationId,
    activeTurnId: null,
    composerLocked: false,
    transcript: [],
    ended: false,
    ratingSubmitted: false,
    confirmingEndChat: false,
    closePrompting: false,
    maxUserInputTokens,
  };
}
