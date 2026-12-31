import type { AttachmentAccept } from "@sentix-ai/protocol";

export interface AttachmentsFeatureConfig {
  /** Whether the framework accepts attachments at all — required for an `attachment_request`
   *  `ui` block to actually be honored (see the design doc → "## Attachments"). Does
   *  *not* add any standing "attach a file" affordance to the composer itself: an end user can
   *  only attach a file in direct answer to an active `attachment_request` card, never
   *  speculatively. */
  enabled: boolean;
  accept?: AttachmentAccept;
  multiple?: boolean;
  maxSizeMB?: number;
  /** Client-side re-encode to AVIF/WebP before upload — quality over downscaling, on by
   *  default, no third-party dependency. The master on/off switch; `imageTransform` below only
   *  refines *when* this runs, it doesn't have its own separate enable flag. */
  optimizeImages?: boolean;
  /**
   * Skips the re-encode entirely when a picked image is already small enough that transforming
   * it wouldn't help — re-encoding/decoding an already-small image just spends CPU (and, for a
   * customer's own `attachmentCompressor`, wall-clock time) for no size benefit. A file is
   * skipped only when it's under *both* `maxSizeKB` and `maxDimensions` — if either is exceeded,
   * the transform still runs.
   */
  imageTransform?: {
    /** Default 2048 (2MB). */
    maxSizeKB?: number;
    /** `[width, height]`, both in pixels. Default `[1920, 1920]`. */
    maxDimensions?: [number, number];
  };
  /**
   * Caps how much original (pre-optimization) file data the widget holds onto in memory at
   * once, across every attachment retained this session — see `AttachmentMetadata.original`
   * (`@sentix-ai/protocol`) and `guides/attachment-compressor.md`'s companion discussion of why
   * an original is retained at all: so the agent can request it back at full fidelity (via the
   * `requestOriginalAttachment` tool) if the optimized version turns out to have lost detail it
   * needed. Oldest-retained-first eviction once this cap is exceeded; every retained original is
   * also evicted as soon as the *next user-authored* turn is sent, regardless of this cap — the
   * agent's realistic window to ask for more detail is its very next reply or two, not
   * indefinitely into the rest of the conversation. Default 25MB (`25 * 1024 * 1024`), matching
   * `GatewayConfig.maxAttachmentRequestBytes`'s own default.
   */
  retainOriginalsMaxBytes?: number;
  /** Text PDFs get a cheap size-heuristic pass; scanned/image PDFs need a lazy-loaded
   *  PDF-rendering module, never bundled into the core widget. */
  optimizePdfs?: "auto" | "always" | "never";
  /**
   * Escape hatch for a customer's own compression logic — the same "customer-authored plug-in,
   * framework just calls it" shape as `processAttachment` on the backend, but for the frontend's
   * pre-upload optimization step. `apps/ui` never imports or bundles the customer's chosen
   * library itself (still genuinely zero-dependency by default); the dependency, if any, lives
   * entirely in the customer's own app bundle. See `guides/attachment-compressor.md` for a
   * worked example.
   */
  attachmentCompressor?: {
    /**
     * Called once per attached file, before the built-in optimizer would otherwise run.
     * `mimeType` is `file.type`, passed explicitly so implementations don't need to reach back
     * into the `File` for it. Return the *exact same* `File` instance to decline handling this
     * particular file (e.g. a compressor that only knows about images, given a PDF) — reference
     * equality (`result === file`) is the signal, not "a file that happens to look the same" —
     * doing so always falls through to the built-in optimizer for that file, regardless of
     * `override`, since there's nothing else to use. A thrown error or a promise that doesn't
     * settle within `timeoutMs` is treated the same way — this is a best-effort optimization
     * pass, never a hard requirement for attaching a file.
     */
    compress: (file: File, mimeType: string) => Promise<File>;
    /**
     * `true` (the default): when `compress` returns a genuinely different file, that result is
     * final — the built-in optimizer never runs on it. `false`: the built-in optimizer still
     * runs afterward, on top of `compress`'s output — a chain, not a replacement. This matters
     * most for a scanned-PDF `compress` that re-renders/re-encodes pages but doesn't do the
     * built-in's structural cleanup (stripping unused objects, deflating streams) — set `false`
     * to still get that pass on the result.
     */
    override?: boolean;
    /**
     * How long to wait for `compress` before giving up and falling back to the built-in
     * optimizer, as if it had declined. Only bounds *waiting* — a customer's `compress` that's
     * still running (e.g. a slow WASM decode) keeps running in the background; there's no way to
     * force-cancel an arbitrary in-flight `Promise`. Defaults to 10000 (10s).
     */
    timeoutMs?: number;
  };
}

/**
 * A video service the widget can show as an embedded player (YouTube and Vimeo are built in).
 * The widget never uses the address a flow gave it as the player's address: it asks the provider
 * to build it, and refuses anything that is not `https` on one of the provider's own `hosts`.
 * Add one through `SentixConfigOptions.media.providers`; a provider with a built-in `id`
 * replaces that built-in.
 */
export interface MediaProvider {
  /** A short unique name, for example `"youtube"`. */
  id: string;
  /**
   * Every host this provider may touch, lower-case: the hosts of the pages it recognises AND the
   * host of the player it builds. A page on another host never matches; a player address on
   * another host is refused.
   */
  hosts: string[];
  /**
   * Builds the player address from a recognised page address, or returns `null` when the address
   * is not a video this provider can play. Read the video id with a strict pattern and put only
   * that id into the player address.
   */
  embedUrl(url: URL): string | null;
  /**
   * Optional picture to show before the visitor presses play, used only when the flow's block has
   * no `poster` of its own. Return `null` for none. Same rules as the player address: `https`, no
   * credentials, on one of `hosts`. Without it (and without a block `poster`) the card shows a plain
   * grey box with the play button.
   */
  posterUrl?(url: URL): string | null;
}

/** Grouped, not one giant object — every option has a sensible default. */
export interface SentixConfigOptions {
  identity: {
    name: string;
    description?: string;
    /**
     * The bot's picture, shown in the header and beside every bot message. An image address
     * (`https://…`, a relative path or a `data:image/…` URI) or an inline `<svg>…</svg>` string.
     * Unset: the built-in chat-bubble mark in `primaryColor`.
     */
    avatar?: string;
  };
  connection: {
    apiUrl: string;
  };
  appearance: {
    theme?: "light" | "dark" | "auto";
    primaryColor?: string;
    position?: "bottom-right" | "bottom-left";
    autoInit?: boolean;
    mount?: boolean;
    /** Structural placement only — fullscreen is a separate, layerable overlay axis, not a
     *  third mode value (see enterFullscreen/exitFullscreen on SentixWidget). */
    mode?: "floating" | "embedded";
    /**
     * The icon on the floating launcher button. An image address (`https://…`, a relative path or
     * a `data:image/…` URI) or an inline `<svg>…</svg>` string; either is drawn through an `<img>`,
     * so a script inside an SVG never runs. Unset: the built-in chat-bubble mark in white.
     */
    chatIcon?: string;
    /**
     * Motion: messages sliding in from their sender, the typing dots, the window opening and
     * closing, the launcher. Default `true`. A visitor whose system asks for reduced motion never
     * sees these, whatever this says.
     */
    animations?: boolean;
  };
  /** Pictures and videos the bot shows (`media` blocks). */
  media?: {
    /**
     * Extra video services to embed, tried before the built-in YouTube and Vimeo (a provider with
     * the same `id` replaces a built-in). See `MediaProvider`. An embedded video loads only after
     * the visitor taps it, so nothing third-party is contacted until then.
     */
    providers?: MediaProvider[];
    /**
     * When set, a picture, poster or video is shown only if its host is in this list (a listed host
     * also covers its subdomains). Anything else is shown as a plain link instead. Unset: any
     * `https` host, which is what the protocol already requires.
     */
    allowedHosts?: string[];
  };
  features?: {
    /**
     * Signals (`SignalEvent`): one-way notifications from the backend to the page.
     */
    signals?: {
      /**
       * Which built-in `sentix.*` signals the widget applies by itself when a server sends them
       * (default: none, they are only delivered to your `SignalEvent` listeners). List exactly
       * what you trust the backend to do to the widget: `"sentix.locale"` (switch the language
       * used for later turns) and `"sentix.auth"` (a server can only sign the user out: the token
       * is cleared). `true` means every built-in this version defines, convenient for demos but
       * not for a locked-down page, because a future version may add more. A listener's
       * `preventDefault()` always skips the built-in.
       */
      builtIn?: string[] | true;
    };
    rating?: boolean;
    feedback?: boolean;
    attachments?: AttachmentsFeatureConfig;
    /**
     * Governs the free-text composer only — whether the end user can send a second plain
     * message before the agent has replied to the first. `true` (the default): the composer
     * locks the instant the user sends one message, and stays locked until the agent's
     * response for that turn arrives — one reply out at a time. `false`: the composer stays
     * open, so the user can send several messages in a row while the agent is still
     * processing earlier ones.
     *
     * This is deliberately unrelated to `ui`-block (options/form) answers — those always lock
     * the instant they're submitted, unconditionally, regardless of this flag. An answered
     * options/form block is final; this flag is only about whether *another plain message* can
     * follow before the agent responds.
     */
    lockInputOnceUserResponded?: boolean;
    /**
     * When the visitor picks "End chat" (as opposed to the host page calling `endConversation()`
     * programmatically — that path never confirms, the host already decided), ask "keep chatting
     * or end chat?" first. Default `false`. The question is `i18n.strings.endChatWarning`.
     */
    confirmBeforeEndingChat?: boolean;
    /**
     * What the header's close (X) button does. `true` (default): it asks "Hide popup or End chat?"
     * (`i18n.strings.closePromptMessage`). `false`: it just hides the popup, and the visitor has
     * no way to end the chat from the widget (the host can still call `endConversation()`).
     */
    showEndChatOnClose?: boolean;
    /**
     * Seconds to wait, once a chat has ended, before the floating popup hides itself. With the
     * rating prompt on, the wait starts when the rating (or its "thanks") is submitted; with it
     * off, when the chat ends. Default `3`. `0` hides at once; a negative number never hides it.
     * Floating mode only: an embedded widget stays where it is.
     */
    closeDelayAfterEnd?: number;
    /**
     * Locks the free-text composer while an agent-posed `text_input`/`options` `ui` block is
     * still unanswered — every block kind except `download_artifact` (an offer, not a question,
     * nothing to lock input over). Named to match `lockInputOnceUserResponded` above
     * deliberately — both lock the same composer, just for different reasons; without this one,
     * a user can type past a pending question instead of answering it, silently skipping
     * whatever client-side validation (`min`/`max`/`pattern`/etc. — see `TextInputBlock` on
     * `@sentix-ai/protocol`) that question carried. There's no way to apply that same validation
     * to arbitrary free text, so locking the escape route is the actual fix, not a stricter
     * composer. Defaults to `true`. The composer's placeholder while locked this way is authored
     * via `i18n.strings.formPendingPlaceholder`, same pattern as `endChatWarning` above.
     */
    lockInputOnFormRequest?: boolean;
    /**
     * Guided mode: on the first open of a conversation, send one programmatic turn
     * (`selection.value === GUIDED_START_VALUE`, empty content) so the server shows its start
     * menu without the user typing anything. Sent at most once per conversation. Default
     * `false`; leave it off for the LLM server, which has nothing to say until the user does.
     */
    startOnOpen?: boolean;
  };
  /** Single grouped object — locale plus any UI string overrides, not split across other
   *  config groups. `locale` rides along in every `ChatTurnRequest` so the backend can
   *  instruct the model to respond in it; there is no separate backend i18n interface. */
  i18n?: {
    /** BCP-47 tag, e.g. "en", "en-IN", "hi". Defaults to the browser's locale if omitted. */
    locale?: string;
    /** Flat key/value overrides for the active locale's UI copy — not a full i18n framework,
     *  just override the defaults. Known keys the widget reads (all optional, all have a
     *  built-in default): `composerPlaceholder`, `greeting` (the opening bubble; when unset the
     *  widget picks a random one — Hi / Hello / Hey or the time-of-day Good morning / afternoon /
     *  evening — and a value set here is shown exactly as written), `endChatWarning` (see
     *  `features.confirmBeforeEndingChat`), `formPendingPlaceholder` (see
     *  `features.lockInputOnFormRequest`), `retryLabel` (button on a retryable error),
     *  `configErrorMessage` (shown when `connection.apiUrl` is empty), `linkButtonBlocked`
     *  (shown instead of a link button whose URL the widget refuses to open), the media
     *  card's `mediaLoadFailed`, `mediaBlocked`, `mediaOpen`, `mediaPlay` and `mediaClose`,
     *  `combineNonImage` / `combineTooLarge` (client-side refusals for an image-combining
     *  file request), and the location card's `locationShare`, `locationFinding`,
     *  `locationFound`, `locationSend`, `locationRetry`, `locationSkip`, `locationSharedText`
     *  (also the text of the visitor's own bubble), `locationAddressPlaceholder`,
     *  `locationDenied`, `locationUnavailable`, `locationTimeout` and `locationUnsupported`, and
     *  the form card's `formSubmit`, `formSkip`, `formSubmittedText` (also the text of the
     *  visitor's own bubble) and `formWhatsAppOnly`.
     *  Chrome copy (all with English defaults): `composerWaiting` (`{name}` is replaced),
     *  `sendLabel`, `sendTooLong`, `launcherLabel`, `closeLabel`, `maximizeLabel`,
     *  `restoreLabel`, `statusDefault` (the subtitle fallback), `closePromptMessage`,
     *  `hidePopup`, `endChat`, `keepChatting`, `ratingPrompt`, `ratingThanks`,
     *  `ratingFeedbackPlaceholder`, `ratingSubmit`, `ratingStar` / `ratingStars` (`{n}`).
     *  Unrecognized keys are simply unused, not an
     *  error, so this stays additive as more widget copy becomes overridable. */
    strings?: Record<string, string>;
  };
}
