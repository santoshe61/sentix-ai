import { h, render } from "preact";
import type {
  DestroyOptions,
  ReInitOptions,
  SentixConfigOptions,
  SentixWidget,
  FormAnswerType,
  FormFieldConstraints,
  SignalMap,
  WidgetEventMap,
  WidgetEventName,
} from "@sentix-ai/types";
import type {
  AttachmentMetadata,
  AttachmentRequestBlock,
  ChatEvent,
  ChatStreamMessage,
  ChatTurnRequest,
  FormAnswer,
  FormBlock,
  LocationAnswer,
  LocationRequestBlock,
  MessageSource,
  OptionsBlock,
  RequestOriginalAttachmentBlock,
  TextInputBlock,
  TranscriptEntry,
  UiBlock,
} from "@sentix-ai/protocol";
import {
  BUILTIN_SIGNAL_NAMES,
  GUIDED_START_VALUE,
  SIGNAL_AUTH,
  SIGNAL_LOCALE,
  effectiveTextValidations,
  isFormAnswer,
  isLocaleTag,
  isLocationAnswer,
  signalProblem,
  validateAnswer,
} from "@sentix-ai/protocol";
import { DEFAULT_CONFIG, mergeConfig } from "./config.js";
import { generateId } from "./id.js";
import { pickGreeting } from "./greeting.js";
import { WidgetEventBus } from "./events.js";
import { injectStyles } from "./styles.js";
import { createInitialState, WidgetStore } from "./state.js";
import type { TranscriptItem, WidgetState } from "./state.js";
import type { Transport } from "./transport/types.js";
import { MisconfiguredTransport } from "./transport/misconfigured-transport.js";
import { FetchTransport } from "./transport/fetch-transport.js";
import { fetchHandshake, FALLBACK_HANDSHAKE_INFO } from "./transport/handshake-client.js";
import type { OptimizedAttachment } from "./attachment-optimize.js";
import { App } from "./ui/App.js";

/** The `"answered"` stage of `FormEvent`, the one whose payload a host listener may change. */
type AnsweredFormEvent = Extract<WidgetEventMap["FormEvent"], { stage: "answered" }>;

/** The optional `ui` block kinds this widget build can draw, sent on every turn (`ChatTurnRequest.uiKinds`). */
const WIDGET_UI_KINDS: string[] = ["media"];

/** Default cap on total in-memory bytes across every retained original attachment at once —
 *  `AttachmentsFeatureConfig.retainOriginalsMaxBytes`'s own default, mirrored here since
 *  `retainOriginalAttachment` needs the numeric fallback either way. Matches
 *  `GatewayConfig.maxAttachmentRequestBytes`'s own default for the same "25MB is this project's
 *  established default attachment-size ceiling" reason. */
const DEFAULT_RETAIN_ORIGINALS_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Concrete `SentixWidget` implementation — one instance per `new SentixAI(configOptions)` call
 * (see the design doc → "## frontend"). Owns the widget's `WidgetStore` (render state),
 * `WidgetEventBus` (the host page's `on`/`off`/`emit` surface), and the `Transport` that sends
 * turns and streams back events. Preact components under `ui/` are pure renderers of
 * `WidgetStore`'s state — every state mutation flows through methods on this class, never
 * directly from a component, so this file is the single place turn lifecycle/lock/rating logic
 * lives.
 *
 * Defaults to `FetchTransport` (`transport/fetch-transport.ts`) against
 * `configOptions.connection.apiUrl` when that's set. When it's left empty and no transport is
 * passed, the widget is misconfigured (R5): it shows a visible configuration notice, locks the
 * composer and uses `MisconfiguredTransport`, which never answers. It no longer falls back to the
 * scripted `MockTransport`, so real visitors can never be given demo replies by mistake; the dev
 * page (`dev-main.ts`) passes `MockTransport` explicitly. An explicit `transport` constructor
 * arg (used by tests, and available to any caller) always wins.
 */
export class SentixWidgetImpl implements SentixWidget {
  private config: SentixConfigOptions;
  readonly store: WidgetStore;
  private readonly eventBus = new WidgetEventBus();
  /** Where turns are sent. Replaced when `init()`/`reInit()` changes `connection.apiUrl`, unless a
   *  transport was passed to the constructor (`customTransport`), which always wins. */
  private transport: Transport;

  /** True when the constructor was given its own transport (tests, the dev page): config changes
   *  never swap it out. */
  private readonly customTransport: boolean;

  /** Opaque token from `setAuth()` — forwarded as-is on every turn request, never inspected. */
  private authToken: unknown = null;

  /** The DOM node the widget is currently rendered into, or `null` before `mount()`/after
   *  `destroy()`. */
  private container: HTMLElement | null = null;

  /** One `AbortController` per in-flight turn, keyed by `turnId` — lets `resetConversation()`/
   *  `endConversation()`/a new concurrent turn cancel a specific turn's stream without
   *  affecting any other turn that happens to be running at the same time. */
  private readonly abortControllers = new Map<string, AbortController>();

  /** Per-turn bookkeeping that the UI doesn't need to read directly: which transcript item (if
   *  any) is the turn's transient status row, so a later event for the same turn can remove it
   *  instead of leaving a stale "Typing…" row on screen; and, only for a turn `runTurn` sent to
   *  auto-resend a retained original (see `handleRequestOriginalAttachment`), the attachment id
   *  to evict from `originalAttachments` once that turn reaches `done`. Every write to an
   *  existing entry here must merge, not replace — see the "status"/"tool_call" cases in
   *  `handleStreamMessage` and `clearStatus` below, all of which only ever mean to touch
   *  `statusItemId`. */
  private readonly turnMeta = new Map<string, { statusItemId?: string; retriedOriginalAttachmentId?: string }>();

  /** Originals retained in memory, keyed by the same attachment id their optimized counterpart
   *  was sent under — populated by `retainOriginalAttachment` (called from `runTurn` whenever an
   *  `OptimizedAttachment.original` was reported), read by `handleRequestOriginalAttachment` when
   *  the agent asks for one back. Insertion order doubles as recency order (a plain JS `Map`
   *  iterates in insertion order), which `retainOriginalAttachment`'s own byte-cap eviction relies
   *  on to evict the oldest entry first. Never persisted — pure in-memory, cleared on
   *  `resetConversation()`/`destroy()`, and every entry is evicted as soon as the *next
   *  user-authored* turn is sent regardless of the cap (see `runTurn`) — see
   *  `AttachmentsFeatureConfig.retainOriginalsMaxBytes`'s own doc comment for the full reasoning. */
  private readonly originalAttachments = new Map<string, File>();

  /** Messages queued by `sendMessage(msg, false)` — deferred, not sent immediately, and folded
   *  into the *next* real turn's content instead (see `sendMessage`'s doc comment on
   *  `SentixWidget`). Held here rather than in `WidgetState` because it's outbound orchestration
   *  state, not something any component renders. */
  private deferredOutbox: string[] = [];

  /**
   * Client-held-history log — `ChatTurnRequest.transcriptSoFar` on every turn after the first,
   * see `runTurn`. Every user message this widget has sent gets appended here immediately
   * (cheap, and needed regardless of which mode the backend turns out to be in); a backend
   * `text` event's `.signed` field (present only when no `storageAdaptor` is configured there —
   * see `TextEvent.signed`'s doc comment on `packages/protocol/src/envelope.ts`) gets appended
   * verbatim, never re-derived, since its signature covers the exact fields the backend assigned.
   * Held here rather than in `WidgetState` for the same reason `deferredOutbox` is: outbound
   * orchestration state, not something any component renders.
   */
  private readonly clientHeldTranscript: TranscriptEntry[] = [];

  /** Flips true the first time a `text` event arrives with `.signed` set — the widget's only
   *  signal that the backend is actually running in client-held-history mode (nothing in
   *  `SentixConfigOptions` says so, since `storageAdaptor` is a backend-only concern). Until
   *  this is true, `clientHeldTranscript` keeps quietly accumulating user entries but `runTurn`
   *  never sends them — a server-held backend has no use for a resent transcript at all (see
   *  `ChatTurnRequest.transcriptSoFar`'s doc comment: "the client sends a reference, not the
   *  full transcript" in that mode), and sending one anyway before we know better would be
   *  paying bandwidth for bytes the backend just ignores. */
  private clientHeldHistoryDetected = false;

  /** Local, unverified ordinal for this widget's own `UserTranscriptMessage` entries — `sequence`
   *  on that type exists for `TranscriptEntry`'s general shape, not because anything currently
   *  checks it (`isVerifiedHistoryEntry` accepts every `role: "user"` entry unconditionally); a
   *  plain incrementing counter is enough to keep entries orderable if that ever changes. */
  private nextUserSequence = 0;

  /** True when there is no `connection.apiUrl` and no explicit transport: the widget cannot talk
   *  to anything and says so (see the class doc comment). */
  private misconfigured: boolean;

  /** The conversation id the guided "start" turn (`features.startOnOpen`) was already sent for,
   *  so reopening the window never sends it twice for the same conversation. */
  private startSentFor: string | null = null;

  /** Pending auto-hide of the popup after a chat ended (`features.closeDelayAfterEnd`). */
  private autoCloseTimer: ReturnType<typeof setTimeout> | null = null;

  /** Ids of the `ui_block`s whose answer is being processed right now (listeners are awaited
   *  before anything is sent), so a second tap on Submit cannot answer the same question twice. */
  private readonly answering = new Set<string>();

  /** What the last user-authored turn sent, kept so a retryable error can offer "try again".
   *  Files are not kept: a retry resends text and selection only. */
  private lastUserTurn: {
    content: string;
    source: MessageSource;
    selectionValue?: string | string[];
    /** True when the turn answered a question card, so a retry is still marked as an answer. */
    isAnswer?: boolean;
    /** The place a location answer shared, so a retry sends it again. */
    location?: LocationAnswer;
    /** The answers a form submitted, so a retry sends them again. */
    form?: FormAnswer;
    /** True for the start turn, which has no visible user bubble to re-show on a retry. */
    silent: boolean;
  } | null = null;

  /** The visitor-facing "this chat is not set up" text: the host's `configErrorMessage`, or English. */
  private configErrorText(): string {
    return this.config.i18n?.strings?.configErrorMessage ?? "This chat isn't set up yet. Please contact the site owner.";
  }

  /**
   * Shows the "this chat is not set up" notice and locks the composer when the widget has no
   * `connection.apiUrl` and no transport (R5). Called from the constructor and again after
   * `resetConversation()` clears the transcript, so the notice survives a reset. Logged to the
   * console too, because the person who can fix it is the developer, not the visitor.
   */
  private applyConfigurationNotice(): void {
    if (!this.misconfigured) return;
    const message = this.configErrorText();
    console.error("[sentix] connection.apiUrl is empty: the widget has nothing to talk to. Set connection.apiUrl.");
    this.store.setState((s) => ({
      composerLocked: true,
      transcript: [...s.transcript, { id: generateId(), kind: "error", message, retryable: false }],
    }));
  }

  constructor(configOptions: SentixConfigOptions, transport?: Transport) {
    this.config = mergeConfig(DEFAULT_CONFIG, configOptions);
    this.customTransport = transport !== undefined;
    this.misconfigured = !transport && !this.config.connection.apiUrl;
    // Evaluated after merging, not as a default parameter value, specifically so the choice can
    // depend on the merged `connection.apiUrl` — see this class's doc comment above.
    this.transport = transport ?? (this.config.connection.apiUrl
      ? new FetchTransport(this.config.connection.apiUrl)
      : new MisconfiguredTransport());
    this.store = new WidgetStore(
      createInitialState(
        generateId(),
        { name: this.config.identity.name, avatar: this.config.identity.avatar, type: "bot" },
        this.config.appearance.mode ?? "floating",
        this.config.appearance.autoInit !== false,
        FALLBACK_HANDSHAKE_INFO.maxUserInputTokens,
      ),
    );

    // Fire-and-forget, same as the built-in fallback's own doc comment describes: fetches once
    // at construction, updates the store when it resolves. Skipped entirely against
    // `MockTransport` (no `connection.apiUrl`) — nothing to hand-shake with. A slow/failed
    // handshake never blocks the widget; the composer just keeps using
    // `FALLBACK_HANDSHAKE_INFO.maxUserInputTokens` until (or unless) this resolves.
    if (this.config.connection.apiUrl) {
      void fetchHandshake(this.config.connection.apiUrl).then((info) => {
        this.store.setState({ maxUserInputTokens: info.maxUserInputTokens });
      });
    }

    this.applyConfigurationNotice();

    if (this.config.appearance.autoInit !== false) {
      // Deferred to a microtask: lets a host page finish constructing `new SentixAI(...)` and
      // attach `on()` listeners before any render/mount side effect fires, so the very first
      // widget event is never missed by a listener the host was still in the middle of adding.
      queueMicrotask(() => this.init());
    }
  }

  // ---------------------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------------------

  init(configOverride?: Partial<SentixConfigOptions>): void {
    if (configOverride) {
      this.applyConfigOverride(mergeConfig(this.config, configOverride), configOverride);
    }
    if (this.config.appearance.mount !== false && !this.container) {
      this.mount(this.defaultMountSelector());
    }
  }

  reInit(configOverride?: Partial<SentixConfigOptions>, options?: ReInitOptions): void {
    // Whatever the visitor was waiting on belongs to the conversation being thrown away.
    this.abortInFlightTurns();
    const next =
      options?.replaceConfig === true
        ? mergeConfig(DEFAULT_CONFIG, configOverride ?? {})
        : mergeConfig(this.config, configOverride ?? {});
    this.applyConfigOverride(next, configOverride ?? {}, options?.replaceConfig === true);
    // The same reset a host gets from `resetConversation()` (new conversation id, auth kept, the
    // start turn allowed again); it also re-reads the identity from the config just applied.
    // `keepConversation: true` skips it, e.g. for a pure re-skin that must not lose the chat.
    if (options?.keepConversation !== true) this.resetConversation();
    if (this.container) {
      this.renderTree();
    } else if (this.config.appearance.mount !== false) {
      this.mount(this.defaultMountSelector());
    }
  }

  isMounted(): boolean {
    return this.container !== null;
  }

  /**
   * Makes `next` the widget's config and brings everything derived from it up to date: the
   * transport (when `connection.apiUrl` changed and no custom transport was given), the agent
   * identity and placement mode held in the store, and — when already mounted — the rendered
   * tree. That last step is what lets `init({ i18n })` or `init({ appearance })` repaint a running
   * widget; before, the config was only merged and nothing re-rendered until a remount.
   *
   * @param next The complete config to use from now on.
   * @param override What the caller passed, to tell which store fields it meant to change (a field
   *   the caller never named is left alone, so `init({ i18n })` cannot undo `setAgentIdentity()`).
   * @param full True when `next` was built from the defaults (`reInit`'s `replaceConfig`), so every
   *   derived field is refreshed rather than only the named ones.
   */
  private applyConfigOverride(next: SentixConfigOptions, override: Partial<SentixConfigOptions>, full = false): void {
    const previousApiUrl = this.config.connection.apiUrl;
    const wasMisconfigured = this.misconfigured;
    this.config = next;

    if (!this.customTransport && (full || next.connection.apiUrl !== previousApiUrl)) {
      this.misconfigured = !next.connection.apiUrl;
      if (wasMisconfigured && !this.misconfigured) {
        // The host just supplied the missing address: drop the "not set up" notice and unlock.
        this.store.setState((s) => ({
          composerLocked: false,
          transcript: s.transcript.filter((i) => !(i.kind === "error" && !i.retryable && i.message === this.configErrorText())),
        }));
      } else if (!wasMisconfigured && this.misconfigured) {
        this.applyConfigurationNotice();
      }
      this.transport = next.connection.apiUrl ? new FetchTransport(next.connection.apiUrl) : new MisconfiguredTransport();
      if (next.connection.apiUrl) {
        void fetchHandshake(next.connection.apiUrl).then((info) => {
          // Ignore an answer for an address the host has since moved away from.
          if (this.config.connection.apiUrl === next.connection.apiUrl) this.store.setState({ maxUserInputTokens: info.maxUserInputTokens });
        });
      }
    }

    const patch: Partial<WidgetState> = {};
    if (full || override.identity?.name !== undefined || override.identity?.avatar !== undefined) {
      // Only a bot identity is replaced: a human agent set by `setAgentIdentity()` stays.
      if (this.store.getState().agentIdentity.type === "bot") {
        patch.agentIdentity = { name: next.identity.name, avatar: next.identity.avatar, type: "bot" };
      }
    }
    if (full || override.appearance?.mode !== undefined) patch.mode = next.appearance.mode ?? "floating";
    if (Object.keys(patch).length > 0) this.store.setState(patch);

    if (this.container) this.renderTree();
  }

  mount(selector: string): void {
    injectStyles();
    if (this.container) {
      // Re-mounting without destroy() first would leave the previous container orphaned in the
      // DOM — tear it down first so mount() is always safe to call again (e.g. after the host
      // page re-renders its own layout and the previous mount point no longer exists). The host's
      // listeners are kept: moving the widget is not the host asking to stop listening.
      this.destroy({ keepListeners: true });
    }
    const container = document.createElement("div");
    container.className = "sentix-widget-root";
    // Fills whatever it's mounted into. In floating mode this is inert — the launcher/popup are
    // position: fixed and escape this box entirely, and document.body has no defined height for
    // a 100% child to resolve against anyway. In embedded mode it's load-bearing: without it,
    // this wrapper (and everything percentage-sized inside it — .sentix-root.sentix-embedded, .sentix-window
    // — see styles.ts) has no defined height to size itself against, a percentage height on a
    // child with an auto-height parent computes as auto, so the widget collapsed to its content's
    // natural height instead of filling the customer's mount point.
    container.style.width = "100%";
    container.style.height = "100%";
    const target = selector === "body" ? document.body : document.querySelector(selector);
    if (!target) {
      throw new Error(`SentixWidget.mount: no element matches selector "${selector}"`);
    }
    target.appendChild(container);
    this.container = container;
    this.renderTree();
    // A window that is already open when it mounts (an embedded widget always is; a floating one
    // is when `autoInit` is on) never goes through `openWindow()`, so its first open happens here.
    // Without this a floating window stayed empty until the visitor closed and reopened it (B9).
    if (this.store.getState().windowOpen) this.ensureGreeting();
  }

  /**
   * Stops every turn still in flight: tells the server to cancel it (B7) and aborts the local
   * stream. The server is told because closing the connection alone does not stop a turn there;
   * that is deliberate, so a dropped connection can resume. Used by `resetConversation()`,
   * `endConversation()` and `destroy()` only, never when a turn simply finishes.
   */
  private abortInFlightTurns(): void {
    for (const [turnId, controller] of this.abortControllers) {
      // Best effort and not awaited: the user has already moved on. `cancelTurn` never throws,
      // the catch only guards a custom transport that does.
      void this.transport.cancelTurn?.(turnId, this.authToken)?.catch(() => undefined);
      controller.abort();
    }
  }

  destroy(options?: DestroyOptions): void {
    if (!this.container) return;
    // Cancel every in-flight turn before tearing down — an orphaned fetch/EventSource still
    // streaming into a destroyed component tree is exactly the "duplicate/zombie widget" failure
    // mode `destroy()` exists to prevent (see the design doc → "## Method surface").
    this.abortInFlightTurns();
    this.cancelAutoClose();
    this.abortControllers.clear();
    this.originalAttachments.clear();
    // Clear host-registered on() listeners too — otherwise a destroy()+mount() cycle (an SPA
    // component unmounting/remounting) leaves every listener from the old mount still firing
    // alongside whatever the host re-registers on the new one.
    // `keepListeners: true` is for a host that tears down and rebuilds the widget on purpose
    // (a route change that re-mounts) and does not want to re-register everything.
    if (options?.keepListeners !== true) this.eventBus.clear();
    // `resetConversation: true` also discards the chat, so a later mount() starts clean.
    if (options?.resetConversation === true) this.resetConversation();
    render(null, this.container);
    this.container.remove();
    this.container = null;
  }

  private renderTree(): void {
    if (!this.container) return;
    // h(App, props) — not App(props) called directly — so Preact's own render pass owns the
    // component invocation. Calling a function component directly bypasses Preact's internal
    // "current component" tracking that hooks (useState/useEffect in App and its children,
    // including use-widget-state.ts) depend on.
    render(h(App, { widget: this, store: this.store, config: this.config }), this.container);
  }

  /** Embedded mode mounts into whatever selector the customer configured (there isn't one in
   *  `SentixConfigOptions` yet beyond the implicit "floating → body" default) — floating mode
   *  always mounts to `body` since it's a fixed-position overlay, not inline content. */
  private defaultMountSelector(): string {
    return "body";
  }

  // ---------------------------------------------------------------------------------------
  // Window visibility (floating mode only — never touches the conversation or triggers rating)
  // ---------------------------------------------------------------------------------------

  openWindow(): void {
    this.store.setState({ windowOpen: true });
    this.ensureGreeting();
  }

  closeWindow(): void {
    this.cancelAutoClose();
    // Leaves fullscreen too: that overlay renders whether or not the popup is open.
    this.store.setState({ windowOpen: false, closePrompting: false, fullscreen: false });
  }

  toggleWindow(): void {
    this.store.setState((state) => ({ windowOpen: !state.windowOpen }));
    if (!this.store.getState().windowOpen) return;
    this.ensureGreeting();
  }

  /** First time the window opens on an empty transcript, seed it with a greeting bubble — same
   *  visual pattern as `design/phase1-wireframes/Main.dc.html`'s opening agent bubble. Not sent
   *  to the backend: purely a widget-authored courtesy message, same category as the
   *  `sendMessage(msg, null)` system-notice case. */
  private ensureGreeting(): void {
    const state = this.store.getState();
    // Guided mode: the server's start node is the greeting, so the random local one would show
    // twice and is skipped. A greeting the host wrote on purpose (`i18n.strings.greeting`) is still
    // shown, above the start turn's reply, because the host asked for that text (B10).
    if (this.config.features?.startOnOpen === true) {
      const configured = this.config.i18n?.strings?.greeting;
      if (configured && state.transcript.length === 0 && this.startSentFor !== state.conversationId) {
        this.pushTranscriptItem({ id: generateId(), kind: "agent_text", content: configured });
      }
      this.maybeSendStart();
      return;
    }
    if (state.transcript.length > 0) return;
    // Without an `i18n.strings.greeting` override, the greeting varies: a random salutation
    // (Hi / Hello / Hey, or the time-of-day one that is true now). A configured string is used
    // exactly as written, since the host app chose that wording on purpose.
    const greeting = this.config.i18n?.strings?.greeting ?? pickGreeting({ name: this.config.identity.name });
    this.pushTranscriptItem({ id: generateId(), kind: "agent_text", content: greeting });
  }

  /**
   * `features.startOnOpen`: asks a guided server to show its start node by sending one silent
   * programmatic turn with the reserved `GUIDED_START_VALUE` selection. At most once per
   * conversation id, so closing and reopening the window never re-sends it; `resetConversation`
   * mints a new id and therefore allows it again. Does nothing when the widget is misconfigured
   * or the conversation has ended.
   */
  private maybeSendStart(): void {
    if (this.config.features?.startOnOpen !== true || this.misconfigured) return;
    const state = this.store.getState();
    if (state.ended || this.startSentFor === state.conversationId) return;
    this.startSentFor = state.conversationId;
    this.runTurn("", "programmatic", { silent: true, selectionValue: GUIDED_START_VALUE, emitTextEvent: false });
  }

  // ---------------------------------------------------------------------------------------
  // Placement mode vs. fullscreen overlay (independent axes — see widget-api.ts)
  // ---------------------------------------------------------------------------------------

  setMode(mode: "floating" | "embedded"): void {
    this.store.setState({ mode });
  }

  enterFullscreen(): void {
    this.store.setState({ fullscreen: true });
  }

  exitFullscreen(): void {
    this.store.setState({ fullscreen: false });
  }

  // ---------------------------------------------------------------------------------------
  // Conversation lifecycle
  // ---------------------------------------------------------------------------------------

  endConversation(): void {
    const state = this.store.getState();
    // "Shown exactly once per conversation" — see the design doc → "## Rating &
    // conversation close". A second close signal (any of its three sources) is a no-op.
    if (state.ended) return;
    this.abortInFlightTurns();
    this.store.setState({ ended: true, composerLocked: true, activeTurnId: null, confirmingEndChat: false, closePrompting: false });
    // With no rating prompt there is nothing left to wait for, so the hide countdown starts now;
    // with one, it starts when the rating is submitted (see `submitRating`).
    if (this.config.features?.rating === false) this.scheduleAutoClose();
  }

  /**
   * Starts the `features.closeDelayAfterEnd` countdown after which the floating popup hides itself
   * once a chat has ended. Does nothing in embedded mode (the widget is part of the page, there is
   * no popup to hide) or when the delay is negative.
   */
  private scheduleAutoClose(): void {
    this.cancelAutoClose();
    const seconds = this.config.features?.closeDelayAfterEnd ?? 3;
    if (seconds < 0 || this.store.getState().mode !== "floating") return;
    this.autoCloseTimer = setTimeout(() => {
      this.autoCloseTimer = null;
      this.closeWindow();
    }, seconds * 1000);
  }

  /** Stops a pending auto-hide, e.g. because the visitor hid or reopened the window themselves. */
  private cancelAutoClose(): void {
    if (this.autoCloseTimer === null) return;
    clearTimeout(this.autoCloseTimer);
    this.autoCloseTimer = null;
  }

  /**
   * What the header's close (X) button calls. With `features.showEndChatOnClose` (default `true`)
   * and a chat still running, it opens the "Hide popup / End chat" choice; otherwise it only hides
   * the popup. Embedded mode has no popup to hide, so there the choice is only offered when it
   * can end the chat.
   */
  requestCloseFromUi(): void {
    const state = this.store.getState();
    if (state.ended || this.config.features?.showEndChatOnClose === false) {
      if (state.mode === "floating") this.closeWindow();
      return;
    }
    this.store.setState({ closePrompting: true });
  }

  /** The visitor dismissed the close choice (Escape or a click outside it). */
  cancelCloseFromUi(): void {
    this.store.setState({ closePrompting: false });
  }

  /**
   * What "End chat" calls — distinct from the public `endConversation()` API. A host page calling
   * `endConversation()` has already decided; a visitor has not confirmed anything yet, so this is
   * where `features.confirmBeforeEndingChat` (default `false`) applies: show the "keep chatting or end chat" prompt and let
   * `confirmEndConversationFromUi()`/`cancelEndConversationFromUi()` decide from there.
   */
  requestEndConversationFromUi(): void {
    if (this.store.getState().ended) return;
    if (this.config.features?.confirmBeforeEndingChat !== true) {
      this.endConversation();
      return;
    }
    this.store.setState({ confirmingEndChat: true, closePrompting: false });
  }

  /** User confirmed the "end chat" warning — actually ends the conversation. */
  confirmEndConversationFromUi(): void {
    this.endConversation();
  }

  /** User backed out of the "end chat" warning — conversation continues unaffected. */
  cancelEndConversationFromUi(): void {
    this.store.setState({ confirmingEndChat: false });
  }

  resetConversation(): void {
    this.cancelAutoClose();
    this.abortInFlightTurns();
    this.abortControllers.clear();
    this.turnMeta.clear();
    this.originalAttachments.clear();
    this.deferredOutbox = [];
    // A fresh conversationId means a fresh signing namespace too — every prior entry here was
    // signed/keyed against the conversationId this reset is about to replace, so none of it is
    // valid (or wanted) history for the new one.
    this.clientHeldTranscript.length = 0;
    this.clientHeldHistoryDetected = false;
    this.nextUserSequence = 0;
    const state = this.store.getState();
    // "Issues a new conversationId ... resets agent identity/state to config defaults. Does
    // not touch auth." — per SentixWidget.resetConversation's doc comment. isAuth is
    // deliberately carried over from the current state, everything else is fresh.
    const fresh = createInitialState(
      generateId(),
      { name: this.config.identity.name, avatar: this.config.identity.avatar, type: "bot" },
      state.mode,
      state.windowOpen,
      state.maxUserInputTokens,
    );
    this.store.setState({ ...fresh, isAuth: state.isAuth });
    this.lastUserTurn = null;
    // New conversation id: the start turn may be sent again. Only when the window is showing,
    // otherwise the next open does it.
    this.startSentFor = null;
    this.applyConfigurationNotice();
    // `ensureGreeting` also re-shows a configured greeting above the new start turn (B10).
    if (fresh.windowOpen && this.config.features?.startOnOpen === true) this.ensureGreeting();
  }

  // ---------------------------------------------------------------------------------------
  // Auth / identity
  // ---------------------------------------------------------------------------------------

  setAuth(token: unknown): void {
    this.authToken = token;
    const isAuth = token !== null && token !== undefined;
    this.store.setState({ isAuth });
    // The same notification channel as a server signal, so a host listens in one place for an
    // authentication change from either side. Nothing is applied for origin "widget".
    this.dispatchSignal(SIGNAL_AUTH, { isAuth }, "widget");
  }

  /**
   * Subscribes to one signal by name, with its payload typed by `SignalMap`. Sugar over
   * `on("SignalEvent", ...)`: the listener runs only for `name` and receives the whole event
   * (including `preventDefault()` and `origin`).
   *
   * @param name The signal name, for example "sentix.locale" or one of your own.
   * @param listener Called for each signal with that name.
   * @returns A function that removes the subscription.
   */
  onSignal<K extends keyof SignalMap>(name: K, listener: (signal: Extract<WidgetEventMap["SignalEvent"], { name: K }>) => void): () => void;
  onSignal(name: string, listener: (signal: WidgetEventMap["SignalEvent"]) => void): () => void;
  onSignal(name: string, listener: (signal: never) => void): () => void {
    const wrapped = (signal: WidgetEventMap["SignalEvent"]): void => {
      if (signal.name === name) (listener as (signal: WidgetEventMap["SignalEvent"]) => void)(signal);
    };
    this.eventBus.on("SignalEvent", wrapped);
    return () => this.eventBus.off("SignalEvent", wrapped);
  }

  /**
   * Delivers one signal to the host's listeners, then, for a signal from the server only, applies
   * the built-in behaviour if the host opted in (features.signals.builtIn) and no listener called
   * preventDefault(). Listeners run synchronously and in isolation (one that throws is logged
   * and skipped).
   *
   * @param name The signal name.
   * @param payload The signal payload (untrusted: it came from the network).
   * @param origin "server" for a stream event, "widget" for one the widget raised itself.
   */
  private dispatchSignal(name: string, payload: unknown, origin: "server" | "widget"): void {
    let prevented = false;
    const event = {
      name,
      payload,
      origin,
      preventDefault: () => {
        prevented = true;
      },
      get defaultPrevented() {
        return prevented;
      },
    } as WidgetEventMap["SignalEvent"];
    this.eventBus.emitIsolated("SignalEvent", event);
    if (prevented || origin !== "server") return;
    if (!this.isBuiltInSignalEnabled(name)) return;
    this.applyBuiltInSignal(name, payload);
  }

  /** Whether the host listed this built-in name (or passed true) in features.signals.builtIn. */
  private isBuiltInSignalEnabled(name: string): boolean {
    const builtIn = this.config.features?.signals?.builtIn;
    if (builtIn === true) return (BUILTIN_SIGNAL_NAMES as readonly string[]).includes(name);
    return Array.isArray(builtIn) && builtIn.includes(name);
  }

  /**
   * Applies a built-in signal that the host opted into. The payload is validated first: an
   * invalid one is ignored with a console warning, never applied.
   *
   * - sentix.locale: later turns carry the new locale.
   * - sentix.auth: a server can only sign the user out. The token is cleared. A server can never
   *   sign a user in, because only the host page holds a token.
   */
  private applyBuiltInSignal(name: string, payload: unknown): void {
    const data = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    if (name === SIGNAL_LOCALE) {
      if (!isLocaleTag(data.locale)) {
        console.warn("[sentix] ignored a sentix.locale signal without a valid locale");
        return;
      }
      this.config = mergeConfig(this.config, { i18n: { locale: data.locale } });
      return;
    }
    if (name === SIGNAL_AUTH) {
      if (data.isAuth !== false) return;
      this.authToken = null;
      this.store.setState({ isAuth: false });
    }
  }

  setAgentIdentity(identity: { name: string; avatar?: string; type: "bot" | "human" }): void {
    this.store.setState({ agentIdentity: identity });
    // Explicitly called out as the canonical example of a `sendMessage(msg, null)`-style system
    // notice in SentixWidget's own doc comment — surface it the same way here.
    this.pushTranscriptItem({
      id: generateId(),
      kind: "system_notice",
      text: identity.type === "human" ? `You're now chatting with ${identity.name}` : `Now chatting with ${identity.name}`,
    });
  }

  setAgentState(state: { label: string; icon?: string }): void {
    this.store.setState({ agentState: state });
  }

  // ---------------------------------------------------------------------------------------
  // Messaging
  // ---------------------------------------------------------------------------------------

  sendMessage(message: string, ccToBackend?: true | false | null): void {
    if (ccToBackend === null) {
      // Never sent to the backend, not a conversation message at all — a system notice.
      this.pushTranscriptItem({ id: generateId(), kind: "system_notice", text: message });
      return;
    }
    if (ccToBackend === true) {
      // Immediate + concurrent, exempt from lockInputOnceUserResponded, marked programmatic so
      // prompt construction can tell it apart from something the end user actually typed.
      this.runTurn(message, "programmatic");
      return;
    }
    // false/omitted: deferred — folded into the next real turn's transcript instead of sent now.
    this.deferredOutbox.push(message);
  }

  /** Called by `Composer` when the end user submits the text box. Not part of the public
   *  `SentixWidget` interface (host pages use `sendMessage`) — this is the internal path for
   *  what the person actually typed.
   * @param files - The composer itself never supplies this anymore (it carries no standing
   *   attachment affordance — see the design doc → "## Attachments"); kept as an
   *   optional parameter only so this method's shape still matches `runTurn`'s general
   *   `options.files`, for any non-composer caller that submits free text with files already in
   *   hand. Already client-optimized when present — see `runTurn`'s `options.files`. */
  submitUserText(content: string, files?: OptimizedAttachment[]): void {
    if (!content.trim() && (!files || files.length === 0)) return;
    this.runTurn(content, "user", { files });
  }

  /** Called by `MessageList`'s block renderers when the user answers a `text_input` or
   *  `options` UI block (and, after `reviewFiles`, an `attachment_request`). Always locks the
   *  block — once submitted, a form/options answer is final and non-resubmittable,
   *  unconditionally; that's not what `features.lockInputOnceUserResponded` governs (see that
   *  field's doc comment on `widget-config.ts` — it's specifically about the free-text composer,
   *  i.e. whether the user can send a second plain message before the agent replies to the first).
   *
   *  The FIRST thing it does is emit `FormEvent`'s `"answered"` stage with the raw answer and wait
   *  for the host's listeners, which may change `value`. Only then does it lock the card and send,
   *  using the (possibly changed) value. A change that no longer passes the block's own rules is
   *  dropped, so a listener can never push an invalid answer past the checks the user's own
   *  answer went through (the server checks again anyway).
   * @param itemId - The `TranscriptItem.id` of the `ui_block` being answered.
   * @param value - The submitted value, already correctly typed by the caller (a real `number`
   *   for `"number"`/`"range"` text inputs — see `ui/MessageItem.tsx`'s `TextInputCard` — a
   *   string/string[] for everything else).
   * @param displayText - Human-readable rendering of `value`, used as the turn's message content
   *   (e.g. the option's label, not its machine `value`). Recomputed when a listener changed
   *   `value`.
   * @param files - Present only when answering an `attachment_request` block — the real files
   *   the user picked, already reviewed by `reviewFiles` and client-optimized (see `runTurn`'s
   *   `options.files`). Every other block kind answers with `undefined`.
   */
  async answerUiBlock(itemId: string, value: unknown, displayText: string, files?: OptimizedAttachment[]): Promise<void> {
    const item = this.store.getState().transcript.find((i) => i.id === itemId);
    if (!item || item.kind !== "ui_block" || item.locked) return;
    // A listener may take a while (it can be async), and the card is still open meanwhile: a
    // second tap on Submit must not start a second answer for the same question.
    if (this.answering.has(itemId)) return;
    this.answering.add(itemId);

    try {
      const formType = formEventTypeFor(item.block);

      // A location question has three possible answers, told apart by `value`: a `LocationAnswer`
      // (the user shared a place), a string (they typed an address instead, which is an ordinary
      // message), or nothing (they skipped an optional question). Listeners get the place in
      // `location` and may replace it; the same stance as `files` for an upload.
      let place: LocationAnswer | undefined;
      let answers: FormAnswer | undefined;
      if (item.block.kind === "location_request") {
        place = isLocationAnswer(value) ? value : undefined;
        const typed = typeof value === "string" ? value : undefined;
        const payload: AnsweredFormEvent = {
          stage: "answered",
          type: "location",
          query: blockQuery(item.block),
          // Never the coordinates: a short note, or the address the user typed.
          value: typed ?? (place ? displayText : ""),
          ...(place ? { location: place } : {}),
        };
        await this.eventBus.emitAwaited("FormEvent", payload);
        if (payload.location !== place && payload.location !== undefined) {
          // A replacement is used only when it is a real place that passes the block's rules.
          if (validateAnswer(item.block, payload.location) === null) {
            place = payload.location;
            value = place;
          } else {
            console.warn("[sentix] a \"FormEvent\" listener replaced the location with one that is not valid; the user's own place is used.");
          }
        }
      } else if (item.block.kind === "form") {
        // A form has two possible answers, told apart by `value`: every field's answer by key, or
        // nothing (an optional form that was skipped). Listeners get the answers in `form` and may
        // replace them; `value` is only a short note, never the answers themselves.
        answers = isFormAnswer(value) ? value : undefined;
        const payload: AnsweredFormEvent = {
          stage: "answered",
          type: "form",
          query: blockQuery(item.block),
          value: answers ? displayText : "",
          ...(answers ? { form: answers } : {}),
        };
        await this.eventBus.emitAwaited("FormEvent", payload);
        if (payload.form !== answers && payload.form !== undefined) {
          // A replacement is used only when it still passes the form's own rules.
          if (validateAnswer(item.block, payload.form) === null) {
            answers = payload.form;
            value = answers;
          } else {
            console.warn("[sentix] a \"FormEvent\" listener replaced the form answers with ones that fail the form's rules; the user's own answers are used.");
          }
        }
      } else if (formType && item.block.kind !== "attachment_request") {
        // An upload was already reported by `reviewFiles`, before its files were processed.
        const payload: AnsweredFormEvent = {
          stage: "answered",
          type: formType,
          query: blockQuery(item.block),
          value: value as string | number | string[],
        };
        await this.eventBus.emitAwaited("FormEvent", payload);
        if (!sameAnswer(payload.value, value)) {
          // The listener changed the answer. Keep the change only if it still passes the block's
          // rules; otherwise the user's own answer stands.
          const issue = validateAnswer(item.block, payload.value);
          if (issue === null) {
            value = payload.value;
            displayText = displayTextFor(item.block, payload.value);
          } else {
            console.warn(`[sentix] a "FormEvent" listener changed the answer to one that fails the question's rules (${issue.message}); the user's own answer is used.`);
          }
        }
      }

      // The card may have been locked, or the transcript reset, while listeners ran.
      const current = this.store.getState().transcript.find((i) => i.id === itemId);
      if (!current || current.kind !== "ui_block" || current.locked) return;

      this.store.setState((s) => ({
        transcript: s.transcript.map((i) =>
          i.id === itemId && i.kind === "ui_block" ? { ...i, answer: value, locked: true } : i,
        ),
      }));

      // Not a TextEvent-worthy message — FormEvent's "answered" stage above already reported this
      // exact answer, correctly typed (a number for "number"/"range", not the string `displayText`
      // is about to become). Emitting TextEvent too would report the same answer twice, with two
      // different value types for the same thing, which reads as a bug, not a feature. See
      // runTurn's `emitTextEvent` parameter.
      // A tapped option also sends its machine value, so a guided server can act on exactly what
      // was chosen instead of re-matching the label text: one string for a single pick, an array of
      // strings for a `multiple` block (the array is how the server tells the two apart). The
      // labels still go as the message content, so a server that ignores `selection` behaves as
      // before.
      const selectionValue =
        item.block.kind === "options" && (typeof value === "string" || (Array.isArray(value) && value.every((v) => typeof v === "string")))
          ? (value as string | string[])
          : undefined;
      if (item.block.kind === "location_request") {
        // A typed address is an ordinary message (an LLM server reads it as words, it is no place
        // and so no answer to the card); a place is the answer, carried in `message.location`; an
        // empty turn is the skip of an optional question.
        const typedAddress = typeof value === "string" && value !== "";
        this.runTurn(typedAddress ? (value as string) : place ? displayText : "", "user", {
          emitTextEvent: false,
          ...(place ? { location: place } : {}),
          isAnswer: !typedAddress,
        });
        return;
      }
      if (item.block.kind === "form") {
        // The answers travel in `message.form`; the text is only a short note, and empty for a skip.
        this.runTurn(answers ? displayText : "", "user", { emitTextEvent: false, ...(answers ? { form: answers } : {}), isAnswer: true });
        return;
      }
      this.runTurn(displayText, "user", { emitTextEvent: false, files, selectionValue, isAnswer: true });
    } finally {
      this.answering.delete(itemId);
    }
  }

  /**
   * Called by an `attachment_request` card when the user presses Send, BEFORE anything is done to
   * the picked files (no compression, no `combine` merge). Emits `FormEvent`'s `"answered"` stage
   * with the raw files and waits for the host's listeners, which may replace `files` (to
   * compress or join pictures their own way). The card then applies the widget's own processing to
   * whatever this returns.
   *
   * A replacement that fails the block's rules (too many files, a file over `maxSizeMB`) is
   * dropped and the user's own files are used, the same stance `answerUiBlock` takes.
   * @param itemId - The `TranscriptItem.id` of the `attachment_request` block.
   * @param files - The files exactly as the user picked them.
   * @returns The files to carry on with: the listeners' replacement, or `files` itself.
   */
  async reviewFiles(itemId: string, files: File[]): Promise<File[]> {
    const item = this.store.getState().transcript.find((i) => i.id === itemId);
    if (!item || item.kind !== "ui_block" || item.locked || item.block.kind !== "attachment_request") return files;

    const payload: AnsweredFormEvent = {
      stage: "answered",
      type: "file",
      query: (item.block as AttachmentRequestBlock).label,
      value: files.map((f) => f.name),
      files,
    };
    await this.eventBus.emitAwaited("FormEvent", payload);

    const replaced = payload.files;
    if (replaced === files || !Array.isArray(replaced) || !replaced.every((f) => f instanceof Blob)) return files;
    const issue = validateAnswer(item.block, replaced);
    if (issue !== null) {
      console.warn(`[sentix] a "FormEvent" listener replaced the files with ones that fail the request's rules (${issue.message}); the user's own files are used.`);
      return files;
    }
    return replaced;
  }

  /**
   * Called by the "try again" button on a retryable error bubble. Re-sends the last turn's text
   * and selection without adding a second copy of the user's bubble. Does nothing when the item
   * is not a still-retryable error (an older error, or one whose turn carried files, which are
   * not kept).
   * @param itemId The `TranscriptItem.id` of the error bubble.
   */
  retryFromError(itemId: string): void {
    const item = this.store.getState().transcript.find((i) => i.id === itemId);
    const turn = this.lastUserTurn;
    if (!item || item.kind !== "error" || !item.retryable || !turn) return;
    this.runTurn(turn.content, turn.source, {
      emitTextEvent: false,
      selectionValue: turn.selectionValue,
      isAnswer: turn.isAnswer,
      location: turn.location,
      form: turn.form,
      silent: turn.silent,
      isRetry: true,
    });
  }

  /**
   * Sends one turn to the transport and streams its events into the transcript/event bus. The
   * single entry point every user-authored or programmatic message eventually reaches.
   * @param content - The turn's message text.
   * @param source - `"user"` for anything the person actually typed/answered, `"programmatic"`
   *   for `sendMessage(msg, true)` — carried straight into `ChatTurnRequest.message.source`.
   * @param options.emitTextEvent - Default `true`. Set `false` only by `answerUiBlock`, whose
   *   `FormEvent` already reports this exact turn's content (correctly typed) — every other
   *   caller (composer submit, `sendMessage`) has no other event reporting what was sent, so
   *   `TextEvent` stays the only signal for those.
   * @param options.files - Real files (already client-optimized) riding along with this turn —
   *   in practice, always an `attachment_request` block answer (`answerUiBlock`), since the
   *   composer itself has no standing attachment affordance of its own.
   *   Assigned a fresh id per file here; `ChatTurnRequest.attachments` carries the metadata,
   *   `transport.sendTurn`'s own `attachmentFiles` map carries the bytes (`AttachmentMetadata`'s
   *   doc comment, `@sentix-ai/protocol`, for why those travel separately). An entry's `original`,
   *   if present, is retained in `originalAttachments` under that same fresh id rather than sent
   *   — see `retainOriginalAttachment`.
   * @param options.selectionValue - Machine value of the option the user tapped, sent as
   *   `message.selection.value` (guided mode). Also used for the start turn.
   * @param options.silent - The turn is not something the user said: no user bubble, no deferred
   *   messages folded in, nothing added to the client-held transcript. Used by the start turn.
   * @param options.isRetry - Re-sending a turn whose bubble is already on screen: no second
   *   bubble and no second client-held transcript entry.
   * @param options.retriedOriginalAttachmentId - Set only by `handleRequestOriginalAttachment`,
   *   for the synthetic turn it sends to resupply one specific original — recorded in `turnMeta`
   *   so `handleStreamMessage`'s "done" case knows which retained original to evict once this
   *   turn finishes, successfully or not.
   */
  private runTurn(
    content: string,
    source: MessageSource,
    options?: {
      emitTextEvent?: boolean;
      files?: OptimizedAttachment[];
      retriedOriginalAttachmentId?: string;
      selectionValue?: string | string[];
      /** Marks the message as the answer to a question card (`message.answer`), so an LLM server
       *  checks it against that card's rules before calling the model. */
      isAnswer?: boolean;
      /** The place a `location_request` answer shared, sent as `message.location`. */
      location?: LocationAnswer;
      /** The answers a `form` submitted, sent as `message.form`. */
      form?: FormAnswer;
      silent?: boolean;
      isRetry?: boolean;
    },
  ): void {
    const state = this.store.getState();
    if (state.ended) return;
    // R5: nothing to send to. The notice is already on screen; sending would only add a user
    // bubble followed by a transport failure.
    if (this.misconfigured) return;

    const silent = options?.silent === true;
    const isRetry = options?.isRetry === true;

    // A new turn supersedes any earlier error: only the latest one may offer "try again".
    this.store.setState((s) => ({
      transcript: s.transcript.map((i) => (i.kind === "error" && i.retryable ? { ...i, retryable: false } : i)),
    }));

    // The agent's realistic window to ask for a retained original is its very next reply or two
    // — once the conversation has moved forward under the user's own steam, holding onto
    // multi-megabyte originals serves no purpose. Only "user"-sourced turns evict — the
    // synthetic "programmatic" turn handleRequestOriginalAttachment itself sends must not evict
    // the very original it's in the middle of resupplying (see retainOriginalAttachment below,
    // which adds this turn's own fresh entries *after* this point).
    if (source === "user") this.originalAttachments.clear();

    // Deferred messages (sendMessage(msg, false)) ride along with the next real turn's content
    // rather than being sent on their own — join them ahead of this turn's own text.
    // A silent start turn or a retry leaves the outbox alone: it belongs to the next real message.
    const foldOutbox = !silent && !isRetry && this.deferredOutbox.length > 0;
    const fullContent = foldOutbox ? [...this.deferredOutbox, content].join("\n") : content;
    if (foldOutbox) this.deferredOutbox = [];

    const turnId = generateId();
    // No bubble for an empty message: that is the answer to an optional question the user chose
    // to skip, and an empty speech bubble would just look like a bug.
    if (!silent && !isRetry && fullContent !== "") {
      this.pushTranscriptItem({ id: generateId(), kind: "user_text", content: fullContent });
    }
    if (options?.emitTextEvent !== false && !silent && !isRetry) {
      // Both MessageSource values ("user" and "programmatic") are non-agent content from
      // TextEvent's point of view — see its doc comment on widget-events.ts. A host page that
      // cares about the "user" vs "programmatic" distinction specifically already knows it,
      // since it's the one calling sendMessage(msg, true) in the first place.
      this.eventBus.emit("TextEvent", { content: fullContent, source: "user" });
    }

    const isConcurrent = source === "programmatic";
    if (!isConcurrent) {
      // features.lockInputOnceUserResponded governs the free-text composer specifically —
      // whether the user can fire off a second plain message before the agent has replied to
      // the first (false: yes, multiple messages can be in flight at once; true, the default:
      // no, the composer stays disabled until this turn's `done` event, see
      // handleStreamMessage's "done" case below). It has nothing to do with ui_block answers —
      // those always lock on submit, unconditionally, see answerUiBlock above.
      const shouldLockComposer = this.config.features?.lockInputOnceUserResponded !== false;
      this.store.setState({ activeTurnId: turnId, composerLocked: shouldLockComposer });
    }

    const controller = new AbortController();
    this.abortControllers.set(turnId, controller);
    this.turnMeta.set(turnId, { retriedOriginalAttachmentId: options?.retriedOriginalAttachmentId });

    // One fresh id per file, reused as both this file's ChatTurnRequest.attachments entry and
    // its multipart form-field name on the wire (AttachmentMetadata.id's own doc comment) — a
    // plain id -> bytes lookup on the backend, never positional ordering. Built as a single list
    // of {id, ...OptimizedAttachment} entries first so the same id is used consistently across
    // the bytes map, the metadata array, and original-attachment retention below.
    const attachmentEntries = options?.files?.length
      ? options.files.map((f) => ({ id: generateId(), ...f }))
      : [];
    const attachmentFiles = attachmentEntries.length ? new Map(attachmentEntries.map((e) => [e.id, e.file])) : undefined;
    const attachments: AttachmentMetadata[] | undefined = attachmentEntries.length
      ? attachmentEntries.map((e) => ({
          id: e.id,
          filename: e.file.name,
          mimeType: e.file.type || "application/octet-stream",
          size: e.file.size,
          original: e.original
            ? { size: e.original.file.size, width: e.original.width, height: e.original.height, format: e.original.file.type || "application/octet-stream" }
            : undefined,
        }))
      : undefined;
    // Retain each attachment's original (if any) for possible later on-demand re-upload — see
    // originalAttachments' own doc comment. Deliberately after the eviction above, so this turn's
    // own fresh originals are never evicted by their own turn's "clear prior turns' originals" step.
    for (const entry of attachmentEntries) {
      if (entry.original) this.retainOriginalAttachment(entry.id, entry.original.file);
    }

    const request: ChatTurnRequest = {
      conversationId: state.conversationId,
      turnId,
      message: {
        content: fullContent,
        source,
        ...(options?.selectionValue !== undefined ? { selection: { value: options.selectionValue } } : {}),
        ...(options?.isAnswer === true ? { answer: true } : {}),
        ...(options?.location !== undefined ? { location: options.location } : {}),
        ...(options?.form !== undefined ? { form: options.form } : {}),
      },
      token: this.authToken,
      locale: this.config.i18n?.locale,
      // Tells a server this widget can draw `media` blocks, so one that also sends the link as text
      // for older widgets (`legacyMediaFallback`) can skip it here.
      uiKinds: WIDGET_UI_KINDS,
      // Everything *before* this turn — this turn's own message is already carried by `message`
      // above, never duplicated into transcriptSoFar too (see ChatTurnRequest's own doc comment).
      // Omitted entirely (not just empty) until we've actually seen the backend is in
      // client-held mode — see `clientHeldHistoryDetected`'s doc comment.
      transcriptSoFar: this.clientHeldHistoryDetected ? [...this.clientHeldTranscript] : undefined,
      attachments,
    };
    // Recorded *after* building the request above, so it lands in transcriptSoFar starting
    // from the *next* turn onward, not this one — matching handleStreamMessage's "text" case,
    // which appends this same turn's assistant reply/replies right after this.
    if (!silent && !isRetry) {
      this.clientHeldTranscript.push({ role: "user", content: fullContent, turnId, sequence: this.nextUserSequence++ });
    }
    // Remembered for "try again". A turn carrying files cannot be replayed (the bytes are not
    // kept), so it clears the slot and its error bubble offers no retry.
    this.lastUserTurn = attachmentEntries.length
      ? null
      : { content: fullContent, source, selectionValue: options?.selectionValue, isAnswer: options?.isAnswer, location: options?.location, form: options?.form, silent };

    this.transport
      .sendTurn(request, (streamMessage) => this.handleStreamMessage(streamMessage), controller.signal, attachmentFiles)
      .catch((error: unknown) => {
        // A deliberate cancellation (resetConversation/endConversation/destroy calling
        // controller.abort()) surfaces here as a rejected promise too — but those callers already
        // reset activeTurnId/composerLocked themselves, so synthesizing an error+done pair for a
        // conversation state that's already moved on would misattribute a stray error bubble to
        // whatever the widget shows next. Only a genuine transport failure (network down, DNS
        // failure, etc. — now reachable for real via FetchTransport, where sendTurn's own error
        // response handling never throws) should reach the branch below.
        if (error instanceof DOMException && error.name === "AbortError") return;
        this.handleStreamMessage({
          conversationId: state.conversationId,
          turnId,
          turnSequence: -1,
          timestamp: new Date().toISOString(),
          event: {
            type: "error",
            error: {
              category: "internal",
              code: "transport_failure",
              message: error instanceof Error ? error.message : "Transport failed",
              retryable: true,
            },
          },
        });
        // Every turn must end in a `done` event or the composer stays locked forever — the
        // server's own turn-pipeline guarantees this (it "never throws — catches all errors and
        // emits error then done"), so a transport that fails before ever reaching the server must
        // uphold the same contract itself, matching FetchTransport's own error-path handling.
        this.handleStreamMessage({
          conversationId: state.conversationId,
          turnId,
          turnSequence: -1,
          timestamp: new Date().toISOString(),
          event: { type: "done", turnId },
        });
      })
      .finally(() => {
        this.abortControllers.delete(turnId);
      });
  }

  /** Translates one streamed `ChatEvent` into transcript mutations and/or a widget event
   *  emission — the single place that maps wire-protocol events to on-screen state, mirrored
   *  by `MockTransport` today and by the real transport in Phase 4/5 without this method
   *  changing. */
  private handleStreamMessage(streamMessage: ChatStreamMessage): void {
    const { turnId, event } = streamMessage;
    this.clearStatus(turnId);

    switch (event.type) {
      case "status": {
        const itemId = generateId();
        this.pushTranscriptItem({ id: itemId, kind: "status", label: event.label, icon: event.icon });
        this.turnMeta.set(turnId, { ...this.turnMeta.get(turnId), statusItemId: itemId });
        break;
      }
      case "text": {
        this.pushTranscriptItem({
          id: generateId(),
          kind: "agent_text",
          content: event.content,
          ...(event.hint ? { hint: event.hint } : {}),
        });
        this.eventBus.emit("TextEvent", { content: event.content, source: "agent" });
        // Present only in client-held-history mode (no storageAdaptor configured on the
        // backend) — see TextEvent.signed's doc comment. Appended verbatim, never re-derived:
        // its signature covers the exact {content, role, conversationId, turnId, sequence} the
        // backend assigned, so re-signing or reshaping it here would just make it unverifiable.
        if (event.signed) {
          this.clientHeldHistoryDetected = true;
          this.clientHeldTranscript.push(event.signed);
        }
        break;
      }
      case "ui": {
        // Not a user-facing card like every other kind — see RequestOriginalAttachmentBlock's
        // own doc comment (@sentix-ai/protocol) for why this one is handled silently instead of
        // rendered as an interactive ui_block transcript item.
        if (event.block.kind === "request_original_attachment") {
          this.handleRequestOriginalAttachment(event.block as RequestOriginalAttachmentBlock);
          break;
        }
        this.pushTranscriptItem({ id: generateId(), kind: "ui_block", block: event.block, locked: false });
        // Same as a `text` event's `signed`: the backend's note of what was just asked (B5),
        // held verbatim so the next turn can send it back as part of the history.
        if (event.signed) {
          this.clientHeldHistoryDetected = true;
          this.clientHeldTranscript.push(event.signed);
        }
        // "asked" stage — fires before the user has done anything, specifically so a host page
        // can register its own client-side validation against `constraints` ahead of the user
        // submitting a value, not only find out what was asked after the fact.
        const formType = formEventTypeFor(event.block);
        if (formType) {
          this.eventBus.emit("FormEvent", {
            stage: "asked",
            type: formType,
            query: blockQuery(event.block),
            constraints: buildConstraintsFor(event.block),
          });
        }
        break;
      }
      case "tool_call": {
        const itemId = generateId();
        this.pushTranscriptItem({ id: itemId, kind: "status", label: `Using ${event.name}…` });
        this.turnMeta.set(turnId, { ...this.turnMeta.get(turnId), statusItemId: itemId });
        this.eventBus.emit("ToolEvent", { toolCallId: event.toolCallId, name: event.name });
        break;
      }
      case "tool_result": {
        this.eventBus.emit("ToolResultEvent", { toolCallId: event.toolCallId, output: event.output });
        break;
      }
      case "signal": {
        // A malformed signal is dropped (same limits the server enforces), never delivered.
        const problem = signalProblem(event.name, event.payload);
        if (problem !== null) {
          console.warn(`[sentix] ignored a malformed signal: ${problem}`);
          break;
        }
        this.dispatchSignal(event.name, event.payload, "server");
        break;
      }
      case "error": {
        // Shown as its own item kind (not a plain agent bubble) so a retryable error can carry a
        // "try again" button. Retry only makes sense when there is a remembered turn to resend.
        this.pushTranscriptItem({
          id: generateId(),
          kind: "error",
          message: event.error.message,
          retryable: event.error.retryable === true && this.lastUserTurn !== null,
        });
        this.eventBus.emit("ErrorEvent", event.error);
        break;
      }
      case "done": {
        this.abortControllers.get(turnId)?.abort();
        this.abortControllers.delete(turnId);
        // Evict the retained original this turn was specifically sent to resupply, regardless of
        // whether the turn actually succeeded — either way, this widget's one chance to serve it
        // has now passed. See runTurn's `options.retriedOriginalAttachmentId`.
        const retriedId = this.turnMeta.get(turnId)?.retriedOriginalAttachmentId;
        if (retriedId) this.originalAttachments.delete(retriedId);
        this.turnMeta.delete(turnId);
        this.store.setState((s) =>
          s.activeTurnId === turnId ? { activeTurnId: null, composerLocked: false } : {},
        );
        break;
      }
      default:
        // Unknown future event `type` — the widget-versioning decision (see
        // the design doc → "## Protocol versioning & compatibility") requires graceful
        // degradation, so an event this build doesn't recognize is silently ignored rather than
        // throwing and breaking the whole turn.
        break;
    }
  }

  /** Removes the transient status/tool-call row for `turnId`, if one is currently shown — every
   *  non-status event for a turn implicitly supersedes whatever status row preceded it. */
  private clearStatus(turnId: string): void {
    const meta = this.turnMeta.get(turnId);
    if (!meta?.statusItemId) return;
    const statusItemId = meta.statusItemId;
    this.store.setState((s) => ({ transcript: s.transcript.filter((i) => i.id !== statusItemId) }));
    this.turnMeta.set(turnId, { ...meta, statusItemId: undefined });
  }

  /** Stashes `file` in `originalAttachments` under `id`, then enforces
   *  `AttachmentsFeatureConfig.retainOriginalsMaxBytes` (default 25MB) by evicting the
   *  oldest-retained entries first — insertion order doubles as recency order for a plain `Map`,
   *  see `originalAttachments`'s own doc comment. Called from `runTurn` once per attachment that
   *  reported an `original`. */
  private retainOriginalAttachment(id: string, file: File): void {
    this.originalAttachments.set(id, file);
    const capBytes = this.config.features?.attachments?.retainOriginalsMaxBytes ?? DEFAULT_RETAIN_ORIGINALS_MAX_BYTES;
    let total = 0;
    for (const retained of this.originalAttachments.values()) total += retained.size;
    while (total > capBytes && this.originalAttachments.size > 0) {
      const oldestId = this.originalAttachments.keys().next().value;
      if (oldestId === undefined) break;
      total -= this.originalAttachments.get(oldestId)!.size;
      this.originalAttachments.delete(oldestId);
    }
  }

  /**
   * Handles a `request_original_attachment` `ui` block — the agent asking for a specific
   * attachment's full-resolution original back, per `RequestOriginalAttachmentBlock`'s own doc
   * comment (`@sentix-ai/protocol`). Silently ignores an id this widget has no retained original
   * for (already evicted, or a stale/hallucinated id) — same "no-op on an unrecognized
   * reference" stance the backend's own `requestOriginalAttachment` tool takes for the same case.
   *
   * Otherwise, automatically sends a new, `programmatic`-sourced turn carrying just that one
   * file — `programmatic` because this is the widget itself initiating the turn, not something
   * the person typed, the same tier `sendMessage(msg, true)` uses. The turn's own content is a
   * short, human-readable note (doubling as the "tell the user it's in progress" signal you'd
   * otherwise need a separate transient status concept for) — it also becomes real message
   * content the model receives alongside the file, which is fine: it's an accurate description
   * of what's happening.
   */
  private handleRequestOriginalAttachment(block: RequestOriginalAttachmentBlock): void {
    const original = this.originalAttachments.get(block.attachmentId);
    if (!original) return;
    this.runTurn("Sending the full-resolution version of the attached image…", "programmatic", {
      files: [{ file: original }],
      emitTextEvent: false,
      retriedOriginalAttachmentId: block.attachmentId,
    });
  }

  private pushTranscriptItem(item: TranscriptItem): void {
    this.store.setState((s) => ({ transcript: [...s.transcript, item] }));
  }

  /** Called by `Rating` once the user submits a score (+ optional feedback). Not part of the
   *  public `SentixWidget` interface — rating has no dedicated framework storage
   *  (the design doc → "## Rating & conversation close": "event-only, confirmed, no
   *  framework storage"), it only ever becomes a `RatingEvent` for the host page to listen to. */
  submitRating(score: 1 | 2 | 3 | 4 | 5, feedback?: string): void {
    if (this.store.getState().ratingSubmitted) return;
    this.store.setState({ ratingSubmitted: true });
    this.eventBus.emit("RatingEvent", { score, feedback });
    this.scheduleAutoClose();
  }

  /**
   * Called by a link the bot shows when the visitor clicks it, before the browser follows it.
   * Fires `LinkEvent` synchronously so a host listener can take over the navigation.
   *
   * @param link The link's already-safe URL and how it is drawn.
   * @returns `true` when a listener called `preventDefault()` (the caller must then stop the
   *   browser's own navigation), `false` otherwise. Never throws: a broken listener must not
   *   take a working link away from the visitor, so it is logged and the link is followed.
   */
  handleLinkClick(link: { url: string; label: string; newTab: boolean; display: "button" | "text" }): boolean {
    let prevented = false;
    const event: WidgetEventMap["LinkEvent"] = {
      ...link,
      preventDefault: () => {
        prevented = true;
      },
      get defaultPrevented() {
        return prevented;
      },
    };
    // Isolated: a listener that throws is logged and skipped, and the others still run.
    this.eventBus.emitIsolated("LinkEvent", event);
    return prevented;
  }

  // ---------------------------------------------------------------------------------------
  // Event bus passthrough
  // ---------------------------------------------------------------------------------------

  on<K extends WidgetEventName>(event: K, listener: (payload: WidgetEventMap[K]) => void): void {
    this.eventBus.on(event, listener);
  }

  off<K extends WidgetEventName>(event: K, listener: (payload: WidgetEventMap[K]) => void): void {
    this.eventBus.off(event, listener);
  }

  emit<K extends WidgetEventName>(event: K, payload: WidgetEventMap[K]): void {
    this.eventBus.emit(event, payload);
  }
}

/**
 * Maps a `ui_block`'s wire shape onto `FormEvent`'s `type` field — see that field's doc comment
 * on `widget-events.ts` for the collapsing rules (`multiline`/`text` → `"text"`, `tel`/`mobile`
 * → `"phone"`, `range` → `"slider"`). Returns `undefined` for block kinds `FormEvent` doesn't
 * cover (`attachment_request`, `download_artifact`, and any future/unknown kind) — callers treat
 * that as "don't emit".
 */
export function formEventTypeFor(block: UiBlock): FormAnswerType | undefined {
  if (block.kind === "options") {
    return (block as OptionsBlock).multiple ? "multi-select" : "select";
  }
  if (block.kind === "attachment_request") return "file";
  if (block.kind === "location_request") return "location";
  if (block.kind === "form") return "form";
  if (block.kind !== "text_input") return undefined;

  const inputType = (block as TextInputBlock).inputType;
  switch (inputType) {
    case undefined:
    case "text":
    case "multiline":
      return "text";
    case "tel":
    case "mobile":
      return "phone";
    case "range":
      return "slider";
    case "number":
    case "email":
    case "url":
    case "date":
    case "time":
    case "month":
    case "week":
      return inputType;
  }
}

/** The agent's actual question this block is answering — always the block's own `label`, for
 *  every kind `formEventTypeFor` recognizes. Pulled out to its own function only so
 *  `answerUiBlock` doesn't need its own `as <Concrete>` cast (see the matching cast pattern and
 *  its rationale in `ui/MessageItem.tsx`). */
export function blockQuery(block: UiBlock): string {
  return (block as TextInputBlock | OptionsBlock | AttachmentRequestBlock | LocationRequestBlock | FormBlock).label;
}

/** Everything a host page's custom validator would need to check a value against, ahead of the
 *  user submitting one — see `FormEvent`'s `"asked"` stage doc comment on `widget-events.ts`.
 *  Only ever called for block kinds `formEventTypeFor` already returned a type for
 *  (`text_input`/`options`/`attachment_request`). The result is the block's own `validations`
 *  (with a text input type's built-in defaults filled in), plus `required` and, for a choice, the
 *  offered options — the same keys the block itself used, nothing renamed. */
export function buildConstraintsFor(block: UiBlock): FormFieldConstraints | undefined {
  if (block.kind === "options") {
    const b = block as OptionsBlock;
    return { ...b.validations, ...(b.required !== undefined ? { required: b.required } : {}), options: b.options };
  }
  if (block.kind === "text_input") {
    const b = block as TextInputBlock;
    const rules = effectiveTextValidations(b.inputType, b.validations);
    if (Object.keys(rules).length === 0 && b.required === undefined) return undefined;
    return { ...rules, ...(b.required !== undefined ? { required: b.required } : {}) };
  }
  if (block.kind === "attachment_request") {
    const b = block as AttachmentRequestBlock;
    if (b.validations === undefined && b.required === undefined) return undefined;
    return { ...b.validations, ...(b.required !== undefined ? { required: b.required } : {}) };
  }
  if (block.kind === "location_request") {
    // A place has no rules beyond being a valid one; only whether it may be skipped is worth telling.
    const b = block as LocationRequestBlock;
    return b.required !== undefined ? { required: b.required } : undefined;
  }
  if (block.kind === "form") {
    // A form's own rules live on its fields (and each field is announced when its card is drawn);
    // all that is worth telling here is whether the whole form may be skipped.
    const b = block as FormBlock;
    return b.required !== undefined ? { required: b.required } : undefined;
  }
  return undefined;
}

/** Whether two answers are the same: equal primitives, or arrays with the same items in order. */
function sameAnswer(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => item === b[i]);
  return a === b;
}

/**
 * The text a changed answer is sent as: an option answer becomes its labels (a value with no
 * matching option is kept as it is), anything else its plain string form.
 */
function displayTextFor(block: UiBlock, value: unknown): string {
  if (block.kind === "options") {
    const options = (block as OptionsBlock).options;
    const values = Array.isArray(value) ? value : [value];
    return values.map((v) => options.find((o) => o.value === v)?.label ?? String(v)).join(", ");
  }
  return Array.isArray(value) ? value.join(", ") : String(value);
}
