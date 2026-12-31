# Changelog

All notable changes to `sentix-ai`, newest first. The short release notes that npm and GitHub show
come from Changesets (`.changeset/`, written to `apps/api/CHANGELOG.md` at release time). This file is
the fuller development log, folded together at each release.

## 0.3.0 — 2026-12-31

No breaking changes and no upgrade steps; everything is additive. If your page sets a Content Security Policy and
shows YouTube videos, add `img-src https://i.ytimg.com` (and `i.ytimg.com` to `media.allowedHosts` if you set it) so the
new video thumbnail can load.

### Added

- **Widget lifecycle.** `reInit(overrides?, { replaceConfig?, keepConversation? })` starts a fresh conversation with a new
  config and repaints, keeping the mount point, the auth token and your `on()` listeners (mounts again if the widget was
  destroyed). `destroy({ keepListeners?, resetConversation? })` takes options (default unchanged: listeners are removed).
  `isMounted()` tells whether the widget is on the page.
- **`optionsLabel` on guided `message` nodes** (a string or a function of the turn). The engine resolves its own `strings`
  once at the start of a turn, so on the turn an action changed the language the options card kept the old heading
  ("Please choose one:" above buttons in the new language). A node's `optionsLabel` follows the language the action just set.
- **`legacyMediaFallback`** (guided server option, off by default): also sends each `media` block as text (caption and
  address) to a client that did not say it can draw media. Widgets released before `media` existed show only "this
  version can't display this" for the block. The widget and the WhatsApp channel now declare support through the new
  optional `ChatTurnRequest.uiKinds`, so they never get the extra line.
- **`primaryLanguage(tag)`** in `sentix-ai/protocol` (`hi-IN` to `hi`).
- **`MediaProvider.posterUrl(url)`** (optional): a thumbnail for the video card before the visitor presses play, used when
  the block has no `poster`. It is checked like the player address (https, no credentials, a host of the provider) and
  respects `media.allowedHosts`. The built-in YouTube provider uses `https://i.ytimg.com/vi/<id>/hqdefault.jpg`.

### Fixed

- **`init(overrides)` on a running widget now repaints it.** It only merged the config before, so a new
  `i18n.strings`, `identity` or `appearance` showed nothing until a reload. It also refreshes the agent identity and mode,
  and switches the transport when `connection.apiUrl` changes (supplying a missing `apiUrl` clears the "not set up" notice).
  A human agent set with `setAgentIdentity()` is left alone. Calling `mount()` on a mounted widget no longer removes your
  `on()` listeners.
- **Embedded YouTube videos play.** The player frame sent no referrer and YouTube answered "Video player configuration
  error" (153). The frame now sends the page's origin only (`strict-origin-when-cross-origin`, never the path or query);
  pictures keep `no-referrer`.
- **Signals are no longer replayed when a stream resumes.** They are live-only notifications, but the resume record kept
  them, so a reconnect could run a host handler twice (a logout, a language switch). A signal sent while the client was
  disconnected is lost.

### Changed

- The release workflow's `changesets/action` v2 input names and npm registry authentication are corrected (CI only).
- The `sentix-ai` and `apps/ui` package descriptions use the renamed API names (`createSentixServer`,
  `createSentixGuidedServer`, `dist/sentix.min.js`, `dist/sentix.js`).

## 0.2.0 — 2026-12-31

Upgrade notes (a renamed or removed name keeps no alias, so update before upgrading):

- **Renamed, everything now says Sentix; only the top-level class is `SentixAI`.**

  | Before | Now |
  |---|---|
  | `window.Chatbot` | `window.SentixAI` |
  | `createChatbotServer` | `createSentixServer` |
  | `createGuidedServer` | `createSentixGuidedServer` |
  | `defineTool` | `defineSentixTool` |
  | types `ChatbotWidget`, `ChatbotConfigOptions`, `ChatbotServerConfig`, `ChatbotServer` | `SentixWidget`, `SentixConfigOptions`, `SentixServerConfig`, `SentixServer` |
  | `dist/chatbot.js`, `dist/chatbot.min.js` (+ `.sri`) | `dist/sentix.js`, `dist/sentix.min.js` (+ `.sri`) |
  | `chatbot-standalone` command | `sentix-standalone` |
  | env `CHATBOT_CONFIG_PATH`, default `./chatbot.config.js` | `SENTIX_CONFIG_PATH`, default `./sentix.config.js` |
  | data folder `.chatbot/` (`store.sqlite`, `conversations.sqlite`) | `.sentix/` (move the files if you want to keep the data) |
  | log prefix `[chatbot]`, DOM ids `chatbot-widget-*`, dev global `window.__chatbot` | `[sentix]`, `sentix-widget-*`, `window.__sentix` |

  Update imports, the widget `<script src>` (and its `integrity` hash), your Docker `CMD`/env, and any code or
  scripts that read the old folder or log prefix. Pinned CDN URLs of earlier releases keep working.
- **Peer dependency:** `zod` must now be `^4.6.7` (was `^4.5.2`); earlier 4.x releases can exhaust memory when
  validating oversized collections. `ai` is unchanged (`^7.0.84`).
- **Widget option replaced:** `features.confirmEndChat` (default `true`) is now `features.confirmBeforeEndingChat`
  (default `false`): the "end chat?" question is off unless you turn it on.
- **Widget header:** it now has two buttons, maximize and close. The separate "End chat" button is gone; close asks
  "Hide popup or End chat?" (`features.showEndChatOnClose`, default `true`; `false` makes close only hide the popup).
- **Popup hides itself** `features.closeDelayAfterEnd` seconds (default `3`) after a chat ended (after the rating is
  submitted). Set a negative number to keep the old behaviour of staying open.
- There is no built-in mount path: `createSentixServer` and `createSentixGuidedServer` return a handler
  that routes at its own root (`/chat`, `/handshake`, ...). Mount it under any prefix and set `connection.apiUrl`.
- **Breaking for custom CSS:** the widget's CSS classes `cb-*` (for example `.cb-root`, `.cb-dark`) are renamed to
  `sentix-*`, with no alias. Update any host stylesheet selectors.
- **Breaking for listeners:** the `authentication` stream event and the widget's `AuthenticationEvent` are removed.
  An authentication change is now the built-in signal `sentix.auth`: listen with
  `widget.onSignal("sentix.auth", ...)` (it also fires, with `origin: "widget"`, when you call `setAuth()`). The
  server never sent the old event, so only code that listened to it needs to change.
- **Types:** these flow fields can now be a function of the turn's context as well as a string: `message.hint`,
  `ask.prompt` and `ask.input`, `attach.prompt` / `hint` / `skip.label`, `locate.prompt` / `hint`, `end.text` / `hint`,
  and `authRequired.text` / `linkLabel`. Code that reads those fields from a `GuidedFlow` object (not just writes
  them) must now handle a function. `EndNode` is generic (`EndNode<TAuthUser>`), and `GuidedServerConfig.strings`
  may be a function.
- Everything else is additive and optional; defaults keep the previous behaviour.

### Added

- **API reference** section in the README: every option of `new SentixAI`, `createSentixServer`,
  `createSentixGuidedServer` and `defineSentixTool`, the widget methods and events, and every export and constant.
- **Widget options:** `appearance.chatIcon` (launcher icon) and `identity.avatar` take an image URL, a `data:` URI or
  an inline `<svg>`; `appearance.animations` (default `true`); `features.showEndChatOnClose`,
  `features.confirmBeforeEndingChat`, `features.closeDelayAfterEnd`.
- **Every widget text is overridable** through `i18n.strings` (placeholder, waiting text, send / close / maximize /
  launcher titles, "Hide popup", "End chat", "Keep chatting", rating prompt and thanks, typing label, subtitle
  fallback). Keys are listed in FEATURES.md.
- **Motion:** messages slide in from their sender, a typing indicator shows while a reply is pending, the popup,
  launcher, fullscreen and dialogs animate, and bubbles have a small tail pointing at their sender. All of it is off
  with `appearance.animations: false` or when the visitor prefers reduced motion.
- **Feedback on keyboard and pointer:** the composer (and card inputs) show hover and focus states in the primary
  colour; buttons show a focus ring. The accent colour is available to CSS as `--sentix-primary`.
- **Signals.** One generic, one-way notification from the backend to the host page, with a name and a JSON payload
  you define. A guided action returns `signals: [{ name, payload }]` and a tool returns `signals` in its output; the
  widget delivers them as `SignalEvent` (`widget.on("SignalEvent", ...)` or the typed `widget.onSignal(name, ...)`,
  with your own names declared in `SignalMap`). Names starting with `sentix.` are built-ins the widget applies only
  when listed in `features.signals.builtIn` (`sentix.locale` switches the language of later turns, `sentix.auth`
  signs the user out; a server can never sign a user in). A listener can `preventDefault()` to skip a built-in.
  Limits: names `[a-z][a-z0-9._:-]{0,63}`, payload plain JSON up to 4 KiB and 5 levels, at most 10 per result; a bad
  signal is dropped and logged. The server now sends `sentix.auth { isAuth: false }` when `verifyAuth` rejects a
  token the client presented.
- **`LinkEvent`.** Fires when the visitor clicks a link the bot shows, before the browser follows it. Call
  `preventDefault()` to route the link through your own router (single-page apps) instead of a full page load.
  Synchronous; not fired for modifier-key or non-primary clicks.
- **Pictures and video (`media` block).** A guided `message` node (or an action's result) takes
  `media: [{ type: "image" | "video", url, caption?, poster?, fallback? }]` (an array or a function of the turn); a
  tool returns a `media` block as its `ui` output. Addresses must be `https` without credentials, at most 10 per
  node; a bad block is replaced by its `fallback` text and logged, and static media is checked at startup. The web
  widget shows pictures lazily with a larger view, video files with controls and no autoplay, and YouTube / Vimeo
  players that are created only after a tap, built by the widget from the video id (the flow's address is never put
  in the frame) in a sandboxed frame. Add your own video services with `media.providers` (accepted only on the
  provider's own hosts) and limit where media may load from with `media.allowedHosts`. WhatsApp sends an image
  message, a video message for `.mp4` / `.3gp`, a text link for any other video address, and the caption with the
  link as text if Meta refuses the file; `whatsapp.renderMedia` lets you send it yourself.
- **Guided localisation hooks (no catalogs are shipped).** `strings` can be a function called every turn
  (`({ locale, authUser, conversationId }) => Partial<GuidedStrings>`); every piece of flow text can be a function of
  the turn's context; `commands` adds your own "back to the start" phrases; `describeIssue` words the message of an answer that broke its question's own rules (a minimum length, a pattern, a file limit, ...) in your language, from the issue's stable `code` and its `limit`; `greetings` adds greetings in any
  language (Hindi, Punjabi and Arabic ones are built in). On WhatsApp, `resolveLocale(phone)` gives the turn a
  language and `words(context)` translates the channel's own words (list button, "Reply with a number.", skip / ok /
  cancel, file and form instructions); a reply is read against the translated word and the English one.
- **Guides:** embedding the widget in any kind of app (plain HTML, CMS, single-page apps, micro-frontends), a
  multi-tenant backend, localising a guided flow, and pictures and video. They replace two integration guides that
  were specific to one application.

### Fixed

- **Security:** the development tooling moved to Vite 8, which clears the open Vite, esbuild, undici, launch-editor and
  source-map-js advisories (all were in dev-only dependencies; `npm audit` now reports none, also with `--omit=dev`).
- Hiding the popup while in fullscreen now also leaves fullscreen (the overlay used to stay on screen).
- **Free-text matching in non-Latin scripts.** The matcher removed every combining mark, which is right for accents on
  Latin letters but deleted vowel signs and the virama in Devanagari, Gurmukhi, Bengali, Tamil, Arabic and similar
  scripts: a Hindi greeting became a different word and distinct words compared equal. Accents are now folded only on
  Latin, Greek and Cyrillic letters, text is recomposed to NFC, zero-width joiners no longer split words, and the
  English plural rule applies to Latin words only. Latin behaviour is unchanged.

### Changed

- The dev sandbox (`npm run dev` fixtures) uses a neutral multi-tenant example (`window.__sentix.setAuth({ tenantId: "tenant-1" })`).
- Tests render components for real with a small fake DOM (`apps/ui/src/test-dom.ts`), still with no DOM dependency.
- **CI and release are one workflow** (`.github/workflows/ci.yml`): a `release` job runs only for pushes to `master`, after
  `verify` passes and a reviewer approves the `npm-release` environment. It publishes to npm and creates the GitHub
  release. Verification no longer runs twice per push.
- `package-lock.json` is back in sync with `apps/ui` (Preact 10); the first 0.2.0 release run had failed at `npm ci`
  with `Missing: preact@10.29.8 from lock file`.

## 0.1.0 — 2026-12-26

Upgrade notes:

- **Breaking for custom CSS:** the widget's CSS variables `--cb-*` are renamed to `--sentix-*`, with no alias.
  Rename them in any host stylesheet. A plain `.cb-root { ... }` override now wins whatever the load order
  (the defaults are declared inside `:where()`).
- Everything else is additive and optional; defaults keep the previous behaviour.

### Added

- **Guided `authRequired.reshow` and `newTab`.** `reshow: false` shows only the login text and link, not the menu
  again under it, so visitors stop ignoring the login button; the run state is untouched, so typed text, later taps
  and "menu"/"restart" still work. `newTab: false` opens the login link in the same tab. `validateFlow` checks both
  are booleans and that the login link is a valid `link_button`.
- **Muted `hint`.** An optional second line under any question block (text input, options, file, location, form and
  each form field) and on `text` events (`TextEvent.hint`). Guided nodes take it on `message`, `end`, `attach`,
  `locate`, on `ask` through `input.hint`, and on `ActionResult`. Display-only (not part of the signed history); the
  model sees it in the "Asked the visitor" note; WhatsApp sends it as its own line.
- **Prefilled answers, closed gaps.** `isUiBlock` (tools, guided flows, form fields) refuses a `defaultValue` that fails
  the block's own validations, a single-choice default given as an array, and a multiple default with more picks than
  `validations.max`. A single-choice list with a default gets a "Confirm (label)" button. The system prompt tells the
  model to prefill from what it knows and never invent. WhatsApp names the suggestion (`Suggested: X. Reply ok to use
  it.`), `ok` accepts it, and Flow dropdown/radio/checkbox get `init-value` (not yet checked against Meta's live validator).
- **Rich text.** Light Markdown plus a Pandoc-style span `[text]{.class}` with `muted`, `red`, `green`, `blue`, `badge`
  (combinable, nestable with bold/italic), H1 to H3 headings (deeper levels draw as H3). One shared definition in
  `@sentix-ai/protocol` (`rich-text.ts`: `RICH_TEXT_CLASSES`, `normalizeRichText`, `stripRichText`,
  `richTextToWhatsApp`, `RICH_TEXT_PROMPT`). Unknown classes are dropped and the words kept, malformed spans are plain
  text, raw HTML is never interpreted. The model is taught the grammar in the system prompt, the server cleans model and
  flow text, and WhatsApp gets `*bold*`/`_italic_` and plain words. Card labels and hints render inline markup too.
- **Documented theming.** Every widget colour, plus the new `--sentix-color-muted/red/green/blue`, `--sentix-badge-*`,
  `--sentix-h1/h2/h3-size`, `--sentix-hint-*` and `--sentix-error`, is listed in FEATURES.md with defaults and an
  override example.

### Known limits

- A span cannot straddle two streamed model segments (it renders as plain text).
- `validateFlow` does not warn about unknown span classes; they are dropped silently.
- Full run: protocol 57, widget 204 and API 543 of 545 tests pass; the two failures are tiered-store tests hitting a
  Windows `EPERM` on temp-directory cleanup, unrelated to this release.

## 0.0.2 — 2026-12-23

Upgrade notes:

- `ai` and `zod` are now **optional peer dependencies**. An LLM server on 0.0.1 got them
  automatically; after upgrading, run `npm install sentix-ai ai zod`. A guided-only install
  (`sentix-ai/guided`) no longer pulls them in.
- **Breaking: question blocks use one set of keys.** The flat `min`/`max`/`step`/`minLength`/`maxLength`/`pattern`
  of `text_input`, and `maxFiles`/`maxSizeMB` of `attachment_request` and the guided `attach` node, moved into
  `validations` (`maxFiles` is now `validations.max`). `isUiBlock` rejects the old keys with a pointer to the new
  one. `selection.value` is now `string | string[]`.

### Added

- **One set of input keys in every mode** (LLM tools, guided nodes, widget). `required` (default true),
  `defaultValue`, `validations`, `options.display` (`"list"` or `"select"`), `searchable` (a type-to-filter
  dropdown, with removable pills when `multiple`), `link_button.display` (`"button"` or `"text"`),
  `message.answer`. The shared check is `validateAnswer` in `@sentix-ai/protocol`; the widget keeps Submit
  disabled until the answer passes, and **the server checks the answer again** (a guided server against the node it
  is waiting on, an LLM server against the last question card it sent, kept in the `Store`). A refused answer gets
  the reason and the question again, and the model is not called. The widget's `FormEvent` `"answered"` fires
  first, before anything is sent, and a listener may change the answer (or the files, through `reviewFiles`).
  Guided `message` nodes take the same keys and `multiple: true` makes a multi-pick.
- **WhatsApp answers and guided over WhatsApp.** A tap is always an answer; after a question the next typed reply
  or file is the answer (checked like on the web), then the next message is ordinary. `skip` and `cancel` work.
  Options go out as buttons (3), a list (10, with descriptions) or numbered text; `multiple` is numbered text
  and the reply becomes an array; `text_input` and `attachment_request` carry a format hint; `link_button` is a URL
  button. Files are taken only when asked for and of the accepted type (voice notes and video via
  `accept: "audio"` and `"video"`); stickers and unrequested files are refused. `createGuidedServer` takes the same
  `whatsapp` config, so a guided flow answers on WhatsApp too.
- **WhatsApp typing indicator and reply context.** The visitor sees "typing…" as soon as a reply is certain, in
  both servers. When they swipe-reply to one of our messages, the model is shown it as `In reply to: "..."`
  (`message.replyTo`; the words come from the server's own copy, never the client).
- **`location_request` question.** The answer is `message.location { latitude, longitude, name?, address? }`,
  checked by the server. Web: a card with the browser's geolocation, then "Send location", a typed-address field
  when the browser cannot give a position, Skip when optional. WhatsApp: Meta's location request message. Guided:
  a new `locate` node. Coordinates are personal data: kept out of every server event and audit record, and the
  widget's `FormEvent` carries them in `location`, never in `value`. A typed address is plain text, not geocoded.
- **`form` question** (several questions, one Submit). `{ kind: "form", label, fields, cta?, required? }`; each field
  is a `text_input` or `options` block with a `key`; the answers are `message.form`, and the server checks every
  field against its own rules. Web: one card. WhatsApp: a native WhatsApp Flow, either built and published from
  `fields` (new optional `whatsapp.businessAccountId`; cached by a hash so it is published once) or sent from a
  `flowId` built in Meta's builder. If a Flow cannot be made, the visitor gets the questions as plain text and an
  `audit` event says why. Form answers are kept out of server events. A guided `form` node, file fields in a form
  and compiling a whole guided flow into one Flow are not built (a static Flow cannot branch on a choice or
  loop).
- Widget i18n keys for the new cards (`location*`, `form*`); the dev page's scripted mock now walks through every
  input type.

### Not verified

No real Meta account was used for the WhatsApp parts (Flow JSON, Flows API, `nfm_reply` shape, the URL button text
limit); a mismatch shows up as an `audit` event and the plain-text fallback. Not looked at in a browser: the typed-
address and permission-denied states of the location card.

### Fixed

- **Widget opening (B9, B10).** A floating window that starts open (`appearance.autoInit` on) now runs its
  opening step at mount: the guided start turn for `features.startOnOpen` (once per conversation) and
  the greeting. Before, it stayed empty until the visitor closed and reopened it. A greeting set in
  `i18n.strings.greeting` is no longer dropped when `startOnOpen` is on: it is shown above the start
  turn, and again after `resetConversation()`. Without a configured greeting the random local one is
  still skipped in guided mode. (`apps/ui/src/widget.ts`)
- **WhatsApp (B3).** Taps on reply buttons and list rows were ignored. A tap now arrives as the option
  title with the option `value` as `message.selection.value`, so a guided flow matches it exactly. A
  media caption is kept as the message text. (`apps/api/src/channel/whatsapp-channel.ts`)
- **The model forgets what it asked (B5, partly).** A question or file shown as a `ui` block
  (`text_input`, `options`, `attachment_request`, `download_artifact`, `link_button`) is now recorded in
  the history as one bracketed line, for example `[Asked the visitor: "What is your pincode?"]`: stored
  as an assistant message with server-held history, or signed and sent back by the widget with
  client-held history. `UiEvent` has a new optional `signed` field in the protocol. The system prompt
  explains the note and tells the model never to write one. Tool results are still not stored between
  turns, on purpose (personal data, and they would travel to the browser).
  (`apps/api/src/turn/ui-history.ts`, `turn-pipeline.ts`, `packages/protocol/src/envelope.ts`)

### Changed

- **CDN file (B11).** The package ships `dist/chatbot.min.js` and `dist/chatbot.min.js.sri` (the same
  already-minified bytes as `chatbot.js`), and `jsdelivr` / `unpkg` point at it. jsDelivr used to build its
  own `chatbot.min.js` with its own Terser version, which could break a pinned SRI hash without
  notice. Pin `dist/chatbot.min.js` with the hash in `dist/chatbot.min.js.sri`; `chatbot.js` and its
  `.sri` still ship. (`scripts/package-widget.mjs`, `apps/api/package.json`)
- **Dependencies (B12).** `ai` and `zod` moved from `dependencies` to optional `peerDependencies`
  (still dev dependencies for the build). The compiled `sentix-ai/guided`, `sentix-ai/types` and
  `sentix-ai/protocol` entries import neither. `npm run release:verify` now installs the tarball, imports the
  guided entry with no `ai` present, then installs the peers and imports `sentix-ai`.
  (`apps/api/package.json`, `scripts/verify-package.mjs`, the standalone `Dockerfile` comment)

### Docs and release

- README, FEATURES and the integration guide name `chatbot.min.js`; README documents the new install
  command, the WhatsApp taps and the opening behaviour.
- Tests added: widget opening (fake `document`, no DOM library), WhatsApp parsing and `ingest`,
  `ui-history`, two pipeline tests and a widget round trip, and later the input, WhatsApp, location and form
  work above. Totals at release: protocol 48, widget 198, backend 526.
- Release notes for npm and GitHub: the changesets in `.changeset/` (`fixes-for-0-0-2`, `unified-input-types`,
  `whatsapp-inputs`, `whatsapp-typing-reply`, `whatsapp-location`, `whatsapp-forms`), all `sentix-ai`: patch.
  The version is raised by the release workflow, not by hand. `npm run release:verify` passed on the tarball.

## 0.0.1 — first release

First public release of `sentix-ai`: the LLM server (`createChatbotServer`), the LLM-free guided server
(`sentix-ai/guided`), the Web and WhatsApp channels, and the widget as `dist/chatbot.js` for the npm CDN.
Apache-2.0. Published with the Changesets release workflow.
