# Changelog

All notable changes to `sentix-ai`, newest first. The short release notes that npm and GitHub show
come from Changesets (`.changeset/`, written to `apps/api/CHANGELOG.md` at release time). This file is
the fuller development log, folded together at each release.

## 0.0.2 — 2026-12-22

Upgrade note: `ai` and `zod` are now **optional peer dependencies**. An LLM server on 0.0.1 got them
automatically; after upgrading, run `npm install sentix-ai ai zod`. A guided-only install
(`sentix-ai/guided`) no longer pulls them in.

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

- README, FEATURES and the Inboice guide name `chatbot.min.js`; README documents the new install
  command, the WhatsApp taps and the opening behaviour.
- Tests added: widget opening (fake `document`, no DOM library), WhatsApp parsing and `ingest`,
  `ui-history`, two pipeline tests and a widget round trip. Totals: protocol 13, widget 163, backend 380.
- Release note for npm and GitHub: `.changeset/fixes-for-0-0-2.md` (`sentix-ai`: patch). The version is
  raised by the release workflow, not by hand.

## 0.0.1 — first release

First public release of `sentix-ai`: the LLM server (`createChatbotServer`), the LLM-free guided server
(`sentix-ai/guided`), the Web and WhatsApp channels, and the widget as `dist/chatbot.js` for the npm CDN.
Apache-2.0. Published with the Changesets release workflow.
