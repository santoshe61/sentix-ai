# Changelog

All notable changes to `sentix-ai`, newest first. The short release notes that npm and GitHub show
come from Changesets (`.changeset/`, written to `apps/api/CHANGELOG.md` at release time). This file is
the fuller development log, folded together at each release.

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
