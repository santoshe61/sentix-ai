# Sentix-AI

**An extensible chatbot that answers from rules, from AI when it scales, and from a human when it matters.**

[![npm](https://img.shields.io/npm/v/sentix-ai)](https://www.npmjs.com/package/sentix-ai)
[![CI](https://github.com/santoshe61/sentix-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/santoshe61/sentix-ai/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

A self-hosted, npm-installable AI chatbot framework: a small embeddable widget (floating,
embedded, or fullscreen) plus a stateless backend library (`createSentixServer()`) that
customers run inside their own infrastructure and wire up with their own tools. Not a hosted
SaaS.

## Features

- **Answers three ways, one widget.** AI mode (`createSentixServer`) calls a model that can use your
  tools; guided mode (`createSentixGuidedServer`) walks a fixed menu tree with no model, no API key and no
  per-message cost. A human answering is on the roadmap, not built yet.
- **One npm package, three ways to use it.** Backend only, widget only (from the npm CDN, CSS
  included), or both.
- **Your model, your tools.** Bring any Vercel AI SDK model. Tools are typed with `zod`, can require a
  logged-in user, and can ask the user structured questions or offer downloads.
- **Rich in-chat UI.** Text inputs with validation, option lists, file requests that merge several
  photos into one image, link buttons, download cards.
- **Safe by default.** Content moderation, input and output limits, topic scope, upload integrity
  checks (and a hook for your malware scanner), origin allow-list, rate limits, tamper-proof
  client-held history, and error messages that never leak internals.
- **Authentication and ownership.** `verifyAuth` with anonymous visitors allowed, and each
  conversation bound to the first verified user who speaks in it.
- **Attachments.** Real multipart uploads, client-side image and PDF optimization with no extra
  dependency, and an original-quality fallback when the optimized copy loses detail.
- **Channels.** Web (SSE streaming with automatic resume and cancel) and WhatsApp Cloud API.
- **Self-hosted and light.** Mount the handler in your own Node server or run the Docker template.
  The default store is `node:sqlite`; swap in Redis or your own database through two small
  interfaces.
- **Observable.** Events for every turn, model call, tool call and gateway decision, ready for your
  own logging, billing and tracing.
- **Extensible.** Skills that generate tools, storage adaptors, channel adapters and guided flows.

**[FEATURES.md](FEATURES.md)** has every feature in detail, with how to configure each one and a list
of what is not built yet.

## Start here

- **[`FEATURES.md`](FEATURES.md)** — every feature and how to configure it.
- **`CLAUDE.md`** — how to work in this repo (changelog, README upkeep, skills, code-quality
  rules). Read this before making any change.

## Repo layout

```text
packages/
  protocol/   — the versioned Chat Protocol contract (envelope, events, identifiers, UI schema)
  types/      — customer-authored plug-in contracts: Tool, Store, StorageAdaptor,
                ChannelAdapter, VerifyAuth, GatewayConfig, GuardrailsConfig, SecurityConfig,
                backend/widget config
apps/
  ui/         — the embeddable chat widget (Preact). Talks to the real backend over SSE; the
                scripted `MockTransport` is only used by the dev page.
                Client-side attachment optimization: zero-dependency image re-encode (Canvas) and
                PDF structural recompression (hand-rolled parser + CompressionStream).
  api/        — createSentixServer(): Agent Runtime, Execution/Security Gateway, native Web +
                WhatsApp channels, Mounted + Standalone hosting adapters (standalone-template/
                ships a copyable Dockerfile), ui event emission, real multipart attachments,
                content moderation, per-turn multi-tenant systemPrompt/model resolution, llmCall/
                toolCall usage & tracing events, perUser rate limiting. Scanned/image-PDF
                page rendering is not built (needs a real PDF-rendering library, unlike the text-PDF
                structural recompression apps/ui already does). This is the package published as
                `sentix-ai` — see "## Distribution" below; apps/ui's built widget rides along
                inside it.
skills/       — Agent Skills that scaffold new plug-in implementations (see below)
guides/       — worked, task-focused how-tos for a specific config surface (see below)
docs/         — compliance docs shipped alongside the package (see "## Compliance documentation")
changelog/    — one dated file per change, see CLAUDE.md → "## Every code change"
scripts/      — repo-level tooling that isn't a workspace of its own (see "## Distribution")
```

## API reference

Everything the four entry points accept, and everything the package exports. Each option is optional
unless marked **required**. Longer explanations live in the sections further down and in
`FEATURES.md`.

| Entry point | Where it comes from | Runs in |
|---|---|---|
| `new SentixAI(options)` | `window.SentixAI` (CDN script, `dist/sentix.min.js`) | the browser |
| `createSentixServer(config)` | `import { createSentixServer } from "sentix-ai"` | Node (AI agent) |
| `createSentixGuidedServer(config)` | `import { createSentixGuidedServer } from "sentix-ai/guided"` | Node (no LLM, fixed flow) |
| `defineSentixTool(definition)` | `import { defineSentixTool } from "sentix-ai/types"` | Node (a tool for the agent) |

Both servers return `{ handler, on, off }`. `handler` is a plain `(req, res)` request listener that
routes at its own root (`POST /chat`, `POST /chat/:turnId/resume`, `POST /chat/:turnId/cancel`,
`POST /chat/rating`, `GET /handshake`). It has no built-in prefix: mount it wherever you like
(`app.use("/api/sentix", server.handler)`) and set the widget's `connection.apiUrl` to that URL.

### `new SentixAI(options)` (widget)

```js
const bot = new window.SentixAI({ identity: { name: "Aria" }, connection: { apiUrl: "/api/sentix" } });
```

`identity.name` and `connection.apiUrl` are required. `options` is grouped:

| Group | Option | Default | Meaning |
|---|---|---|---|
| `identity` | `name` **(required)** | `"Assistant"` | Title in the header. |
| | `description` | `"AI Assistant"` | Subtitle in the header. |
| | `avatar` | chat-bubble mark | Bot picture: image URL, `data:` URI or inline `<svg>`. |
| `connection` | `apiUrl` **(required)** | `""` | Backend base URL. Empty shows a "not set up" notice. |
| `appearance` | `theme` | `"light"` | `"light"`, `"dark"` or `"auto"`. |
| | `primaryColor` | `"#6D5EF5"` | Accent color. Also exposed as `--sentix-primary`. |
| | `position` | `"bottom-right"` | `"bottom-right"` or `"bottom-left"`. |
| | `mode` | `"floating"` | `"floating"` (popup) or `"embedded"` (fills a container). |
| | `chatIcon` | chat-bubble mark | Launcher icon: image URL, `data:` URI or inline `<svg>`. |
| | `animations` | `true` | Message, typing, popup and launcher motion. Off for visitors who prefer reduced motion. |
| | `autoInit` | `true` | Initialize on construction. `false`: call `init()` yourself. |
| | `mount` | `true` | Mount into `<body>`. `false`: call `mount(selector)`. |
| `media` | `providers` | YouTube, Vimeo | Extra video services (`MediaProvider[]`). |
| | `allowedHosts` | any `https` | Only show pictures/videos from these hosts. |
| `features` | `rating` | `true` | Rating prompt when a chat ends. |
| | `feedback` | `true` | Optional comment field in the rating prompt. |
| | `attachments` | off | `{ enabled, accept, multiple, maxSizeMB, optimizeImages, imageTransform, retainOriginalsMaxBytes, optimizePdfs, attachmentCompressor }`. |
| | `lockInputOnceUserResponded` | `true` | One reply out at a time. |
| | `lockInputOnFormRequest` | `true` | Lock the composer while a bot question is unanswered. |
| | `showEndChatOnClose` | `true` | Close (X) asks "Hide popup or End chat?". `false`: it only hides. |
| | `confirmBeforeEndingChat` | `false` | Ask "Keep chatting or End chat?" first. |
| | `closeDelayAfterEnd` | `3` | Seconds after a chat ended before the popup hides itself. `0` at once, negative never. |
| | `signals.builtIn` | none | Built-in `sentix.*` signals to apply: a list of names or `true`. |
| | `startOnOpen` | `false` | Send one silent start turn on first open (guided mode). |
| `i18n` | `locale` | browser locale | Sent with each turn. |
| | `strings` | English | Override any widget text. All keys are listed in [FEATURES.md](FEATURES.md). |

**Methods** (on the instance):

| Method | What it does |
|---|---|
| `init(overrides?)`, `reInit(overrides?, { replaceConfig?, keepConversation? })`, `mount(selector)`, `destroy({ keepListeners?, resetConversation? })`, `isMounted()` | Lifecycle. `init()` on a running widget merges the config and repaints it (new `i18n.strings`, `appearance`, identity) without touching the chat. `reInit()` starts a fresh chat with the new config, keeping auth and `on()` listeners. `destroy()` fully tears down. |
| `openWindow()`, `closeWindow()`, `toggleWindow()` | Popup visibility; does not end the chat. |
| `setMode("floating" \| "embedded")` | Switch placement. |
| `enterFullscreen()`, `exitFullscreen()` | Fullscreen overlay. |
| `endConversation()` | End the chat and show the rating prompt (never asks to confirm). |
| `resetConversation()` | Start a new conversation id. |
| `setAuth(token)` | Token sent with every turn (`null` signs out). |
| `setAgentIdentity({ name, avatar?, type })`, `setAgentState({ label, icon? })` | Change the header (for example for a human handoff). |
| `sendMessage(message, ccToBackend?)` | Add a message from the host page. |
| `on(event, fn)`, `off(event, fn)`, `emit(event, payload)` | Widget events (below). |
| `onSignal(name, fn)` | Listen for one signal name; returns an unsubscribe function. |

**Events** for `on`/`off`/`emit`: `TextEvent`, `FormEvent`, `ToolEvent`, `ToolResultEvent`,
`SignalEvent`, `LinkEvent`, `RatingEvent`, `ErrorEvent`.

### `createSentixServer(config)` (AI agent)

```ts
const server = createSentixServer({ systemPrompt, ai: { model }, tools: [] });
server.on("turnDone", (e) => console.log(e.durationMs));
http.createServer(server.handler).listen(3000);
```

| Option | Default | Meaning |
|---|---|---|
| `tools` **(required)** | | Array of `defineSentixTool(...)` results. |
| `systemPrompt` **(required)** | | String, or `(context) => string` resolved per turn. |
| `ai` **(required)** | | `{ model, temperature? }`. `model` is a Vercel AI SDK model, or `(context) => model` per turn. |
| `verifyAuth` | none | `(token, { conversationId }) => authUser \| null`. |
| `suggestTools` | all tools every turn | `(message, context) => { tools?, workflowPrompt? } \| null`, narrows the tools per turn. |
| `store` | bundled sqlite store | Your own `Store`, or `{ maxMemoryEntries?, sqliteFilePath? }` (10,000 entries, `.sentix/store.sqlite`). |
| `storageAdaptor` | none (client-held signed history) | Persist messages, feedback and deletion. |
| `processAttachment` | none | `(input, context) => output`, handles an uploaded file. |
| `gateway.rateLimits` | none | `{ perIp, perSession, perUser, perEndpoint, perTool: { [tool]: rule } }`, each `{ limit, windowSeconds }`. |
| `gateway.costLimits` | none | `{ maxLlmCostPerTurn }`. |
| `gateway.timeouts` | turn budget 60 s | `{ requestMs, llmCallMs, toolMs, turnBudgetMs, attachmentProcessingMs }`. |
| `gateway.maxAttachmentRequestBytes` | 25 MB | Upload body cap. |
| `guardrails.executionLimits` | 20 / 4096 / 2000 | `{ maxToolCallIterations, maxResponseTokens, maxUserInputTokens }`. |
| `guardrails.moderation` | built-in | `{ categories: { [name]: "strict" \| "moderate" \| "off" } }`. |
| `guardrails.topicScope` | none | Plain-language topic the bot may talk about. |
| `guardrails.attachmentSecurity` | integrity check on | `{ verifyIntegrity, scanAttachment }`. |
| `security.allowedOrigins` | none | Origins allowed to call the server, or `"*"`. |
| `security.trustedProxy` | socket address | Number of trusted proxies, or `(request) => ip`. |
| `security.transcriptSigningSecret` | random per start | HMAC key for client-held history; **set it with several instances**. |
| `whatsapp` | off | See the WhatsApp table below. |
| `letUserDownloadTranscript` | `false` | Let the visitor download their own transcript. |

**Server events** (`server.on(name, fn)` / `off`): `rating`, `audit`, `turnDone`, `llmCall`,
`toolCall`, `promptExchange`, `guidedStep` (guided server only).

### `createSentixGuidedServer(config)` (no LLM)

```ts
import { createSentixGuidedServer } from "sentix-ai/guided";
const server = createSentixGuidedServer({ flow });
```

| Option | Default | Meaning |
|---|---|---|
| `flow` **(required)** | | The `GuidedFlow` (nodes: message, ask, attach, locate, action, handoff, end). See "Guided mode" below. |
| `verifyAuth` | none | Same as above. |
| `store` | bundled sqlite store | Same as above. |
| `security` | | `{ allowedOrigins, trustedProxy, transcriptSigningSecret }`. |
| `gateway` | | Only `rateLimits` and `maxAttachmentRequestBytes` apply. |
| `matchIntent` | built-in matcher | Your own `IntentMatcher` (for example `createBuiltinMatcher(...)` with options). |
| `strings` | `DEFAULT_GUIDED_STRINGS` | `Partial<GuidedStrings>`, or `({ locale, authUser, conversationId }) => Partial<GuidedStrings>` per turn. |
| `greetings` | built-in | `{ pattern, canonical }[]` that count as saying hello. |
| `commands` | built-in | Extra "back to the start" phrases. |
| `legacyMediaFallback` | `false` | Also send `media` blocks as text to widgets that predate `media`. |
| `describeIssue` | English wording | Words an answer that broke its question's rules, per turn. |
| `conversationTtlSeconds` | `1800` | Idle expiry of a conversation's state. |
| `whatsapp` | off | See below. |

### `defineSentixTool(definition)`

Returns the definition unchanged, typed. Put the results in `createSentixServer({ tools })`.

| Field | Default | Meaning |
|---|---|---|
| `name` **(required)** | | Unique tool name the model calls. |
| `description` **(required)** | | What it does, written for the model. |
| `inputSchema` **(required)** | | A `zod` schema; the model's arguments are validated against it. |
| `execute(input, context)` **(required)** | | Does the work. `context` has `conversationId`, `turnId`, `toolCallId`, `token`, `authUser`, `signal`. |
| `outputSchema` | none | `zod` schema the result is checked against. |
| `instructions` | none | Extra guidance shown to the model for this tool. |
| `requiresAuth` | `false` | Refuse the call unless `verifyAuth` produced a user. |
| `alwaysInclude` | `false` | Offer this tool every turn even when `suggestTools` narrows. |
| `timeoutMs` | the turn's budget | Per-tool timeout. |

### `whatsapp` (both servers)

| Option | Meaning |
|---|---|
| `appSecret`, `accessToken`, `phoneNumberId`, `verifyToken` **(required)** | Meta credentials and webhook handshake token. |
| `businessAccountId` | Lets a `form` block be sent as a native WhatsApp Flow. |
| `mapIdentity(phone)` | Phone number to `{ conversationId, token? }`. Default: the number itself. |
| `resolveLocale(phone)` | Language of a sender, for the turn. |
| `words(context)` | Translate the channel's own words (`WhatsAppWords`). |
| `renderMedia(media, context)` | Send a `media` block yourself; return `true` when done. |

### What the packages export

| Import | Runtime exports | Types |
|---|---|---|
| `sentix-ai` | `createSentixServer` | |
| `sentix-ai/guided` | `createSentixGuidedServer`, `validateFlow`, `collectFlowProblems`, `GuidedFlowError`, `createBuiltinMatcher`, `normalizeText`, `DEFAULT_GUIDED_STRINGS`, `GUIDED_MAX_INPUT_TOKENS` (500) | `GuidedServerConfig`, `GuidedFlow`, `GuidedNode`, `GuidedStrings`, `GuidedContext`, `IntentMatcher`, ... |
| `sentix-ai/types` | `defineSentixTool` | `ToolDefinition`, `ToolExecutionContext`, `Store`, `TieredStoreOptions`, `StorageAdaptor`, `ChannelAdapter`, `HostingAdapter`, `VerifyAuth`, `SuggestTools`, `ProcessAttachmentHandler`, `SentixServerConfig`, `SentixServer`, `AiConfig`, `GatewayConfig`, `GuardrailsConfig`, `SecurityConfig`, `WhatsAppConfig`, `WhatsAppWords`, `ServerEventMap`, `SentixConfigOptions`, `SentixWidget`, `WidgetEventMap`, `MediaProvider`, `GuidedServerConfig`, ... |
| `sentix-ai/protocol` | the constants and functions below | the wire types (`ChatTurnRequest`, `ChatEvent`, `UiBlock`, ...) |
| CDN script | `window.SentixAI` | |

**Constants** from `sentix-ai/protocol`: `PROTOCOL_VERSION` (`"0.1.0"`), `GUIDED_START_VALUE`
(`"__start__"`), `SIGNAL_LOCALE` (`"sentix.locale"`), `SIGNAL_AUTH` (`"sentix.auth"`),
`BUILTIN_SIGNAL_NAMES`, `BUILTIN_SIGNAL_PREFIX`, `SIGNAL_NAME_PATTERN`, `MAX_SIGNAL_PAYLOAD_BYTES`,
`MAX_SIGNAL_PAYLOAD_DEPTH`, `MAX_ANSWER_LENGTH`, `MAX_FORM_FIELDS`, `FORM_KEY_PATTERN`,
`MAX_LOCATION_TEXT_LENGTH`, `MAX_MEDIA_PER_RESULT`, `MAX_MEDIA_URL_LENGTH`,
`MAX_MEDIA_CAPTION_LENGTH`, `MAX_MEDIA_FALLBACK_LENGTH`, `DEFAULT_EMAIL_PATTERN`,
`DEFAULT_MOBILE_PATTERN`, `DEFAULT_TEL_NUMBER_PATTERN`, `TEL_CODE_PATTERN`, `RICH_TEXT_CLASSES`,
`RICH_TEXT_PROMPT`.

**Functions** from `sentix-ai/protocol`: `validateAnswer`, `effectiveTextValidations`,
`estimateTokens`, `describeAccept`, `acceptToMimePatterns`, `mimeMatchesAccept`, `isUiBlock`,
`isFormAnswer`, `isLocationAnswer`, `isHttpsMediaUrl`, `isLocaleTag`, `isBuiltinSignalName`,
`signalProblem`, `isVerifiedHistoryEntry`, `encodeHandshake`, `decodeHandshake`, `normalizeRichText`,
`stripRichText`, `richTextToWhatsApp`, `richTextSpanPattern`, `knownSpanClasses`.

The standalone host (`sentix-standalone` command) reads `SENTIX_CONFIG_PATH` and `PORT`; see
"Standalone hosting" below.

## Distribution

The whole project publishes as **one npm package, `sentix-ai`** (`apps/api`). There is no
separate frontend package and no other package to install. It serves three kinds of user:

| You are... | What you do |
|---|---|
| **Frontend only** (you already have a backend that speaks the Chat Protocol) | Load the widget from the npm CDN with one `<script>` tag. The bundle injects its own CSS; there is nothing else to install or import. |
| **Backend only** | `npm install sentix-ai ai zod` (plus a provider such as `@ai-sdk/openai`), then `createSentixServer()`. For the LLM-free guided mode, `npm install sentix-ai` alone is enough: `createSentixGuidedServer()` from `sentix-ai/guided` needs neither `ai` nor `zod`. |
| **Both** | Install the package in the backend and load the widget from the CDN in the frontend. Same package, same version. |

```html
<!-- Frontend: pin the version, and add the SRI hash printed by `npm run package` -->
<script src="https://cdn.jsdelivr.net/npm/sentix-ai@<version>/dist/sentix.min.js"
        integrity="sha384-..." crossorigin="anonymous"></script>
```

```ts
// Backend
import { createSentixServer } from "sentix-ai";
import { defineSentixTool } from "sentix-ai/types";      // plug-in contracts + defineSentixTool
import type { ChatTurnRequest } from "sentix-ai/protocol"; // Chat Protocol types
```

`@sentix-ai/protocol` and `@sentix-ai/types` (`packages/`) are **internal workspace packages**, marked
`"private": true` and never published on their own. At pack time `scripts/package-widget.mjs`
copies their built output into the tarball (`bundleDependencies`), so installing `sentix-ai`
is enough, and `sentix-ai/types` / `sentix-ai/protocol` re-export them for your own code.
`unpkg` and `jsdelivr` in `apps/api/package.json` point at `dist/sentix.min.js`, so the bare CDN URL
`https://cdn.jsdelivr.net/npm/sentix-ai` also resolves to the widget. Pin `dist/sentix.min.js` with the
hash in `dist/sentix.min.js.sri`. The package publishes that file itself (the same minified bytes as
`dist/sentix.js`), so the CDN serves it as published; if it were missing, jsDelivr would minify
`sentix.js` on its own and the hash could stop matching without notice.

The widget (`apps/ui`) is a separate Turbo workspace with no runtime relationship to `apps/api` —
`scripts/package-widget.mjs` is the seam that copies its built `dist/sentix.js` into
`apps/api/dist/` and computes the release's Subresource Integrity hash, right before
`npm pack`/`npm publish` (wired in as `apps/api`'s `prepack` script, so a direct `npm publish`
can't ship a stale or missing widget bundle; the `postpack` script removes the temporary copies
again). The same script copies `docs/` (see "## Compliance documentation" below), the root
`LICENSE`, and the two internal packages into `apps/api`:

```bash
npm run package         # from repo root — builds everything, then folds the widget bundle in.
# apps/api/dist/sentix.min.js (and sentix.js) plus their .sri files now exist; the script also prints the
# exact <script> tag (version-pinned, integrity-checked) for this release.
npm run release:verify  # packs, installs the tarball into an empty project, imports every entry
# point, and fails if tests/dev fixtures leaked into the tarball. Needs network access.
```

See the design doc → "## Widget distribution & supply-chain integrity" for why the
version pin and SRI hash matter, not just what generates them.

### Releasing

Published as [`sentix-ai`](https://www.npmjs.com/package/sentix-ai); source at
[github.com/santoshe61/sentix-ai](https://github.com/santoshe61/sentix-ai). The license is
**Apache-2.0** (`LICENSE`). Releases use [Changesets](https://github.com/changesets/changesets); see
[`CONTRIBUTING.md`](CONTRIBUTING.md) for the contributor side.

**Every release after the first**

1. A change that affects package users adds a changeset: `npm run changeset` (patch, minor or
   major, plus a line of release notes). The file lands in `.changeset/`.
2. When changesets reach `master`, `.github/workflows/release.yml` opens a "Version Packages" pull
   request. It bumps the version of `sentix-ai` and of the three workspace packages together (they
   are versioned as one group), and writes `apps/api/CHANGELOG.md`.
3. Merging that pull request publishes `sentix-ai` to npm with provenance and creates a GitHub
   release. CI has already run build, typecheck, tests and `release:verify` first.

**The first release (0.0.1)** needs a little setup, once:

1. Push the repository to GitHub. Add the repository secret `NPM_TOKEN` (an npm automation token
   for the account that will own `sentix-ai`), and under Settings > Actions > General allow
   "Actions to create and approve pull requests".
2. With no changesets pending, the first run of the release workflow on `master` publishes
   `0.0.1`, since that version is not on npm yet. Do not push to `master` until the token is set
   if you want to control when that happens.
3. Or publish by hand: `npm login`, then `npm run release` (builds, then `changeset publish`;
   needs your 2FA code). The name `sentix-ai` is unscoped, so no npm organization is needed.
4. Afterwards check that `https://cdn.jsdelivr.net/npm/sentix-ai@0.0.1/dist/chatbot.min.js` loads, and
   publish the SRI hash from `dist/sentix.min.js.sri` in your docs.

`npm run release:verify` is the pre-flight check: it packs the package, installs the tarball into an
empty project, imports every entry point, and type-checks a small consumer under both modern and
legacy TypeScript module resolution.

## Contributing and community

- [`CONTRIBUTING.md`](CONTRIBUTING.md): setup, what a change needs, how releases work
- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md): Contributor Covenant 2.1
- [`SECURITY.md`](SECURITY.md): report vulnerabilities privately, not as public issues
- Issues and pull requests use the templates in `.github/`

## Compliance documentation

Three docs shipped alongside the package (`docs/`, folded into `sentix-ai`'s own `dist`-
adjacent `docs/` at packaging time — see "## Distribution" above), each grounded in decisions
already made in the design doc, written for a non-developer audience rather than
restating the architecture doc's own framing:

- `docs/privacy-policy-guidance.md` — what to check in *your* privacy policy for the data your
  bot/tools collect (this framework runs on your own infra, so it can't write that policy for
  you) — retention mode, AI-disclosure obligations, every third party your own config actually
  routes data through.
- `docs/guardrails-options.md` — the full `guardrails`/`gateway` config surface, plus config
  recipes for the use-case categories in the design doc's `# Use cases` (support, sales,
  marketing, e-commerce).
- `docs/security-threat-model.md` — what the framework guarantees versus what's your own
  responsibility, for a brand's security reviewer evaluating adoption: trust-tier model,
  transcript-signing guarantee and its explicit non-guarantees, secrets boundary, CORS, webhook
  security, widget supply-chain integrity, and a pre-launch checklist.

## Guides

Task-focused walkthroughs for a specific config surface, worked end-to-end with a real example
— narrower and more example-driven than design docs, and unlike `skills/`, nothing
here scaffolds code for you to run.

- `guides/attachment-compressor.md` — wiring a customer's own compression library into
  `features.attachments.attachmentCompressor` (the widget's zero-third-party-dependency default
  stays in place otherwise).
- `guides/embedding-the-widget.md` — putting the widget into any kind of app: plain HTML and
  server-rendered pages, CMS themes, single-page apps (React, Vue, Angular, ...) and micro-frontends;
  loading the script, lifecycle, authentication, routing bot links through your own router,
  events, CSP/CORS, and hosting the backend for Node and non-Node stacks.
- `guides/multi-tenant-backend.md` — one deployment serving many tenants: per-tenant model and
  credentials (`ai.model` as a function), tenant-scoped read and write tools, and usage
  metering and billing with `on("llmCall")`.
- `guides/images-and-video.md` — pictures and video in a flow or tool: the rules, the web widget
  (lightbox, click-to-load players, your own video services, `allowedHosts`), WhatsApp delivery and
  `renderMedia`, CSP.
- `guides/localising-a-guided-flow.md` — a guided flow in any language: per-turn flow text, a
  per-turn `strings` resolver, matching in any script (greetings, commands, phrases), telling the page
  the language changed, and translating WhatsApp's own words. No catalogs are shipped; these are the
  hooks to plug yours in.

## Skills

Scaffolding generators for the plug-in shapes this project is built around. Each reads
the real current interface before generating and asks clarifying questions rather than
guessing — see the linked `SKILL.md` for exactly what it asks and produces.

- `skills/create-storage-adaptor` — a new `StorageAdaptor` (conversation persistence) for a
  given backing store.
- `skills/create-tool` — a new customer-authored tool (`defineSentixTool`) for the Agent Runtime.
- `skills/create-channel-adapter` — a new channel ("usage layer") like WhatsApp, Telegram,
  WeChat, or a custom web surface.
- `skills/create-flow` — a new guided-mode conversation flow (`GuidedFlow`) for
  `createSentixGuidedServer`, from a description of the branches, questions, files and login rules.

## Development

```bash
npm install
npm run build       # turbo run build across all packages
npm run typecheck    # turbo run typecheck across all packages
npm run test         # turbo run test across all packages (apps/ui and apps/api both)
```

Each package under `packages/*` also supports `npm run build` / `npm run typecheck` directly
(they use TypeScript project references, `tsc -b`).

`npm run dev` from the repo root starts the **real** stack — `apps/api/src/dev-server.ts` (a
real `createSentixServer()`, using `MockLanguageModelV4` from `ai/test` by default so it needs
zero LLM provider API key to try out) on `localhost:3001`, alongside `apps/ui`'s Vite dev server
on `localhost:5173`, wired together via
`VITE_API_URL` so the widget talks to that real backend instead of the scripted mock demo — the
real Execution/Security Gateway, attachment security verification, multipart upload, and SSE
streaming all genuinely run, not just the frontend's own rendering. Running `npm run dev` inside
`apps/ui` on its own (no `VITE_API_URL` set) keeps today's original zero-setup, mock-only
behavior unchanged — useful for pure frontend/UI iteration with nothing else to start:

```bash
npm run dev                    # from repo root — real backend + widget, both together
cd apps/ui && npm run dev      # from apps/ui — widget only, against MockTransport
```

To talk to a **real** model instead of the mock, set three env vars — `dev-server.ts` reads them
itself; `createSentixServer`'s own `ai.model` config always takes a pre-built `LanguageModel`
(see `## Backend (apps/api)` below for why), so this env-var switch is purely a `dev-server.ts`
convenience, not a framework feature:

```bash
# apps/api/.env (gitignored) — picked up automatically by `npm run dev`'s
# `node --env-file-if-exists=.env`
DEV_MODEL_PROVIDER=openai
DEV_MODEL_NAME=gpt-4o
DEV_MODEL_SECRET_KEY=sk-...
```

`@ai-sdk/openai` and `@ai-sdk/groq` are wired up out of the box (both real `devDependencies` of
`apps/api`, dynamically imported inside `dev-server.ts` only when `DEV_MODEL_PROVIDER` is
actually set — never a static import, so nothing here forces either package to exist for the
mock path to keep working; set `DEV_MODEL_PROVIDER=groq` to use the second one). Adding another
provider: `npm install --save-dev @ai-sdk/<name>` in `apps/api`, then add one line to
`dev-server.ts`'s `PROVIDER_LOADERS` map calling that package's own `create<Name>({
apiKey })(modelName)` — every first-party AI SDK provider package follows that same shape.
Missing or unrecognized env vars fall back to the mock model with a `console.warn`, never a
crash.

`dev-server.ts` also wires in an example multi-tenant tool registry (`getBalanceStatus`,
`recordVisit`, `bookDemo`, `updateLeadStage`, plus four read-only reporting tools) backed by
in-memory fixture data — `dev-example-fixtures.ts`/`dev-example-tools.ts`, the shape described in
`guides/multi-tenant-backend.md`. Authenticate as a fake tenant from the browser console —
`window.__sentix.setAuth({ tenantId: "tenant-1" })` (or `"tenant-2"`) — then ask something like
"which customers owe money." The zero-setup mock model only echoes; a real provider (above) is
needed to actually exercise tool-calling.

`npm run build` in `apps/ui` produces `dist/sentix.js`, a single self-contained IIFE bundle —
the same file a customer would eventually load via `<script src="CDN/.../sentix.js">`
(the design doc → "# Usage").

`npm test` in `apps/ui` (`node --test`, zero test-framework dependency — see `CLAUDE.md` → "##
Code quality") covers the DOM-free logic: `WidgetEventBus`, `deepMerge`, `WidgetStore`/
`hasPendingForm`, `generateId`, the `UiBlock → FormEvent` mapping helpers, the PDF
size-heuristic decision, `pdf-recompress.ts`'s parser/rewriter (including real
`CompressionStream`/`DecompressionStream` round-trips, verified independently against
`node:zlib` — both are Node globals too, which is what makes a browser-only module testable
here with no DOM), and `FetchTransport`'s SSE-frame parsing/error handling (mocked `fetch`, no
network). Component rendering isn't covered — that still needs manual/`npm run dev` verification
(this includes `optimizeImageFile`, which needs `<canvas>`/`createImageBitmap`), or a
`jsdom`-based suite as a deliberate future addition, not implied by this one. Run `npm run build`
in `apps/ui` *before* `npm test` if you need both — `vite build` empties `dist/`, and `npm
test`'s own `pretest` (`tsc -b --force`) will restore it, but forcing a full recompile every test
run is wasted work if you already just built.

The widget talks to a real backend automatically once `connection.apiUrl` is set —
`SentixWidgetImpl` picks `FetchTransport` (POSTs to `{apiUrl}/chat`, reads the SSE-framed
streamed response `apps/api`'s Mounted adapter returns) whenever `apiUrl` is non-empty. With an empty
`apiUrl` the widget shows a visible "not set up" notice (overridable with
`i18n.strings.configErrorMessage`), locks the composer and sends nothing; it no longer falls back to
`MockTransport`, so real visitors can never be given scripted replies. The scripted demo is still
used by `npm run dev` in `apps/ui`, whose dev page passes `MockTransport` explicitly. No separate
opt-in call needed. If the backend has no
`storageAdaptor` configured (client-held history mode), the widget also detects this
automatically — no config flag on the frontend either — and starts carrying/resending the signed
transcript itself; nothing else to wire up. `FetchTransport` also resumes automatically if a
turn's connection drops mid-stream (polls `POST {apiUrl}/chat/:turnId/resume` until the turn
reaches a terminal state) — again nothing to configure, it's internal to the transport.
A dropped connection does not stop the turn on the server (that is what lets it resume), so when
the user resets the conversation, ends the chat or the widget is destroyed, the widget also posts
`POST {apiUrl}/chat/:turnId/cancel` (with the same auth token) to stop a turn that is still
running. The route always answers 204 and is checked like resume (only the conversation's owner
can cancel). The turn registry is in memory, so with several server processes send a client's
requests to the same one (sticky routing); a cancel that lands elsewhere is simply ignored and the
turn finishes on its own.

### Backend (`apps/api`)

`createSentixServer(config)` returns `{ handler, on, off }` — `handler` is a plain
`http.RequestListener` (Mounted hosting; for a standalone process see "Standalone hosting"
below), wire it into your own server:

```ts
import http from "node:http";
import { z } from "zod";
import { openai } from "@ai-sdk/openai"; // your own provider package, not a dependency of apps/api
import { createSentixServer } from "sentix-ai";
import { defineSentixTool } from "sentix-ai/types";

const getDuesStatus = defineSentixTool({
  name: "getDuesStatus",
  description: "Looks up a member's outstanding dues by member id.",
  inputSchema: z.object({ memberId: z.string() }),
  outputSchema: z.object({ amountDue: z.number(), currency: z.string() }),
  async execute(input) {
    return { amountDue: 0, currency: "INR" }; // call your own API/DB here
  },
});

const server = createSentixServer({
  tools: [getDuesStatus],
  systemPrompt: "You are a helpful support assistant.",
  ai: { model: openai("gpt-4o") },
  security: { allowedOrigins: ["https://your-site.example"] },
});

http.createServer(server.handler).listen(3000);
```

A tool can hand the user a structured question (`text_input` / `options` / `attachment_request` /
`location_request` / `form`) or a downloadable file (`download_artifact`) by including a `ui` property on whatever it returns
from `execute()` — e.g. `return { ui: { kind: "download_artifact", filename, mimeType, size, url } }`.
The Execution/Security Gateway validates the block's shape and the Agent Runtime emits it as a
`ui` protocol event right after the tool's own `tool_result`; the widget already renders every
`ui` block kind. This is the only path a `ui` block can reach the client through — never the
model's own freeform text — see `ToolDefinition.execute`'s doc comment (`packages/types/src/tool.ts`)
for the full contract.

**Question blocks use the same few keys in every mode** (LLM tools, guided `ask`/`message`/`attach`/
`locate` nodes, the widget):

| Key | On | Meaning |
|---|---|---|
| `required` | all five question blocks (`location_request` has no other key) | Default `true`; `false` lets the visitor leave it empty (the widget shows "Skip"). |
| `hint` | all five question blocks, and a `text` event | Optional muted second line under the label (guidance, an example). Inline rich text only (`**bold**`, `[x]{.muted}`; no headings or lists). On a form, each field has its own. Guided: `hint` on `message`, `end`, `attach`, `locate` nodes and `input.hint` of `ask`; `ActionResult.hint` goes with the last message. Text-only channels send it as its own line. |
| `defaultValue` | `text_input`, `options` | Pre-filled answer the visitor can edit or send as is (an offered value, or an array for `multiple`). It must pass the block's own `validations` (checked when a tool or flow is loaded, so a bad default is refused), and a single-choice list with a default also shows a Confirm button. On WhatsApp the suggestion is named in the question and `ok` accepts it. |
| `validations` | all three question blocks | `{ pattern, min, max, step, minLength, maxLength, maxSizeMB }`, only the keys that make sense for the block. `pattern` must match the whole answer. For `options` (`multiple`) and `attachment_request`, `min`/`max` count picks or files. |
| `multiple` | `options`, `attachment_request` | Several picks / files. A multi answer travels as `selection.value: string[]`. |
| `display` | `options`: `"list"` or `"select"` · `link_button`: `"button"` or `"text"` | `"select"` is a dropdown with its own Submit button. |
| `searchable` | `options` with `display: "select"` | Turns the dropdown into a type-to-filter combobox; with `multiple`, picks show as removable pills. |

The widget keeps Submit disabled until the answer passes these rules, and the **server checks the
answer again**: a guided server against the node it is waiting on, an LLM server against the last
question card it sent in that conversation (the widget marks such a message with `message.answer`),
never against rules the browser reports. A refused answer gets an error text, the question is shown
again, and the model is not called. A `FormEvent` with `stage: "answered"` fires first, before
anything is sent, and a listener may change `value` (or `files` for an upload) to e.g. compress or
join images; a change that breaks the rules is ignored.

**Rich text and theming.** Messages are light Markdown plus one span, `[text]{.class}`, with the classes `muted`, `red`, `green`, `blue` and `badge` (combine them: `[Paid]{.badge .green}`). The model is taught the grammar, the server drops anything else, and WhatsApp gets its own marks. The shared helpers (`validateAnswer`, `normalizeRichText`, the `accept` readers, ...) are exported from `sentix-ai/protocol` (FEATURES.md, "Protocol helpers"). Colours, badge shape, heading sizes and hint style are CSS variables named `--sentix-*` that your page overrides with a plain `.sentix-root { ... }` rule; the full list is in FEATURES.md ("Rich text in messages" and "Theming"). The earlier `--cb-*` variable names were renamed to `--sentix-*`.

**Asking for a location.** `{ kind: "location_request", label, required? }` asks the visitor to share
where they are, and the answer arrives as `message.location: { latitude, longitude, name?, address? }`
(also marked `message.answer`, and checked by the server against the block it sent: both numbers
present and inside their ranges). On the web the card has a "Share my location" button (the browser's
geolocation and its own permission prompt, coordinates rounded to about a metre), then "Send location",
and, when the browser cannot give a position, a field to type an address instead. A typed address is an
ordinary message: an LLM server reads it as words (it is not a place, so it is not an answer), a guided
`locate` node asks again. An optional question also shows "Skip". On WhatsApp it is Meta's own
location request message with its built-in "Send location" button. A location the visitor sends
unprompted is passed as `message.location` too. An LLM server writes the place into the model's text
and the stored history as one line, `Shared location: 12.9716, 77.5946 (Cafe Roma, 12 Main St)`,
built from the checked field, never from the text a client sent. **Coordinates are personal data:**
they are kept out of every server event and audit record, and the widget's `FormEvent` carries them in
`location`, never in `value`. In a guided flow use a `locate` node (`prompt`, `save`, `next`,
`required?`): the place is saved as an object in `ctx.fields[save]`.

**Asking several questions at once (a form).** `{ kind: "form", label, fields, cta?, required? }` shows
a group of questions with one Submit. Each field is an ordinary `text_input` or `options` block with a
`key` (a letter, then letters, digits or `_`, unique in the form; at most 30 fields), so every key
you already know (`inputType`, `validations`, `required`, `multiple`, `display`, ...) works inside it:

```ts
return {
  ui: {
    kind: "form",
    label: "Book a visit",
    fields: [
      { key: "email", kind: "text_input", label: "Your email", inputType: "email" },
      { key: "day", kind: "text_input", label: "Day", inputType: "date" },
      { key: "plan", kind: "options", label: "Plan", options: [{ label: "Basic", value: "basic" }, { label: "Pro", value: "pro" }] },
    ],
  },
};
```

The answers arrive as `message.form`, an object of field `key` → text (an array of texts for a
`multiple` field). The server checks every field against its own rules with the same function that
checks a single question, refuses a key that is not a field, and the LLM server writes the checked
answers into the model's text and the stored history as one line
(`Submitted form: email: me@example.com; plan: pro`). Like a location, **form answers are personal
data**: they stay out of every server event and audit record, and the widget's `FormEvent`
(`type: "form"`) carries them in `form`, never in `value` (a listener may replace `form`).
On the web the form is one card; a form that has only a `flowId` (see WhatsApp below) is not shown
there and does not lock the composer. The widget texts can be changed with `i18n.strings`
(`formSubmit`, `formSkip`, `formSubmittedText`, `formWhatsAppOnly`). Guided flows have no form node
(a guided flow already asks one question after another); use `ask` nodes.

**Breaking change in 0.0.2:** the flat `min`/`max`/`step`/`minLength`/`maxLength`/`pattern` keys of
`text_input` and `maxFiles`/`maxSizeMB` of `attachment_request` and guided `attach` moved into
`validations` (`maxFiles` → `validations.max`); `selection.value` is now `string | string[]`.

To let users attach files (only ever in answer to a tool posing an `attachment_request` block —
see above; the composer itself carries no standing attach affordance), configure
`processAttachment`: the framework auto-registers a `processAttachment` tool the model can call,
wired to your handler.

```ts
const server = createSentixServer({
  // ...tools, systemPrompt, ai, security as above...
  processAttachment: async (file, context) => {
    // file: { filename, mimeType, size, data: Uint8Array } — already client-optimized, but
    // file.mimeType is client-declared, not verified; check real type/size/content yourself.
    const url = await uploadToYourOwnStorage(file);
    return { url };
  },
});
```

Real multipart delivery (bounded, never buffering an arbitrarily large upload into memory) is
wired end-to-end — the widget sends attached files as multipart form parts, the backend parses
and matches them to the model's `processAttachment` calls by id. The request's total size is
capped at 25MB by default; override via `gateway.maxAttachmentRequestBytes`. A turn that carries
attachments with no `processAttachment` configured fails fast with a validation error rather than
silently dropping the files.

**Original-quality fallback.** The widget's own image/PDF optimization (or a customer's
`attachmentCompressor`, see `guides/attachment-compressor.md`) skips small files entirely
(`features.attachments.imageTransform`: below `maxSizeKB` — default 2048 — and `maxDimensions` —
default `[1920, 1920]` — nothing is re-encoded) and keeps the true original in memory for
whatever it does transform. If the optimized version turns out to be missing detail the model
actually needs (blurry OCR text, say), it can call the auto-registered `requestOriginalAttachment`
tool — the widget resends the retained original automatically, as a `programmatic` follow-up
turn, showing the user a short "sending the full-resolution version…" note while it does. Nothing
to configure to enable this; `features.attachments.retainOriginalsMaxBytes` (default 25MB) caps
how much original data is held at once (oldest evicted first), and every retained original is
also dropped as soon as the user sends their next real message — the agent's realistic window to
ask is its very next reply, not indefinitely later in the conversation.

`node:sqlite` (the default `Store`/`StorageAdaptor` backing) needs **Node >= 22.5** — see
`apps/api/package.json`'s `engines` field. `npm test` in `apps/api` needs it too, since the test
suite exercises the real `TieredStore`/`SqliteStorageAdaptor` against `node:sqlite`, not a mock.
Requires no LLM provider API key to *build*/*typecheck*, but a real `LanguageModel` (or AI SDK's
`MockLanguageModelV4` from `ai/test`, used in this project's own manual smoke testing) to
actually run a turn.

**Who is calling, and whose conversation it is.** `verifyAuth` is optional. A `null` result means
an anonymous visitor: the turn goes on with `authUser` undefined, and tools with `requiresAuth`
are what refuse anonymous callers (throw from `verifyAuth` only for a real failure). When
`verifyAuth` is configured, a conversation belongs to the first verified user who speaks in it;
another user, or an anonymous caller, cannot continue or resume it (an anonymous conversation is
open, and whoever logs in during it becomes its owner). Return a user object with a stable `id`
(or `userId`, `sub`, `uid`) so that holds across turns. Ownership lives in the `Store`, so
several server processes need a shared one.

**Errors and ratings.** Only errors the framework or a tool author wrote reach the visitor with
their own message; any other exception is shown as "Something went wrong. Please try again." and
logged on the server. `POST /chat/rating` validates its body (`score` 1 to 5, `feedback` up to
2000 characters), requires a conversation that has had a turn, and, for a conversation owned by a
logged-in user, that user's `token` in the body. The default `Store` writes every change through
to its sqlite file, so counters, idempotency keys and resume state survive a restart on the same
disk.

#### Guided mode (no LLM, fixed menu tree)

`createSentixGuidedServer` from `sentix-ai/guided` serves a fixed tree of choices instead of calling
a model: no API key, no per-message cost. Same endpoints (`/chat`, `/handshake`, resume, cancel,
rating) and the same widget as `createSentixServer`, so a host page does not change except for one
widget option. The design is in the guided-mode design doc.

Try it: `npm run dev:guided` from the repo root starts a sample "Acme Shop" flow
(`apps/api/src/dev-guided-flow.ts`: menu with descriptions, a login-protected order list built at
runtime, a confirm step, a photo request that merges pictures into one, a mobile-number question)
and the widget dev page pointed at it. In the browser console, `window.__sentix.setAuth({ userId:
"u1" })` logs in as a sample user.

Widget side: set `features.startOnOpen: true` so the widget sends one silent start turn on first
open (and shows no random local greeting; the flow's start node is the greeting. A greeting you set
yourself in `i18n.strings.greeting` is still shown above it). This also works when the floating
window starts open (`autoInit` on): the start turn is sent when the widget mounts. Tapped options also send
`message.selection.value`. The widget renders option `description` as a muted second line,
`link_button` blocks (only `https:` URLs and same-origin paths are opened), and merges several
pictures into one image for an `attachment_request` that carries `combine` (WebP by default, retrying
at a lower quality if the result is over the size limit). A retryable error shows a "Try again"
button (`i18n.strings.retryLabel`). From a CDN, it is the same script tag as for the LLM mode (see
"Distribution"):

```html
<script src="https://cdn.jsdelivr.net/npm/sentix-ai@<version>/dist/sentix.min.js" integrity="sha384-..." crossorigin="anonymous"></script>
<script>
  new window.SentixAI({
    identity: { name: "Acme Support" },
    connection: { apiUrl: "https://bot.example.com" },
    features: { startOnOpen: true },
  });
</script>
```

```ts
import { createSentixGuidedServer } from "sentix-ai/guided";

const bot = createSentixGuidedServer({
  flow: {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: {
        kind: "message",
        text: "How can I help?",
        options: [{ label: "Billing", value: "billing", description: "Invoices", next: "billing", phrases: ["invoice"] }],
      },
      billing: { kind: "end", text: "Billing questions are answered here." },
    },
  },
  security: { allowedOrigins: ["https://app.example.com"] },
  store: sharedStore, // pass a shared Store when you run several server processes
});
// bot.handler is an http.RequestListener, mounted exactly like createSentixServer's.
```

Notes: `verifyAuth` is optional and a `null` result means an anonymous visitor; a node with
`requiresAuth` answers anonymous users with `flow.authRequired` (text plus a link button; set
`reshow: false` to offer only the login link instead of drawing the menu again under it, and
`newTab: false` to open the login page in the same tab).
Conversation state lives in the `Store`, one turn at a time per conversation. Free text is matched
to options by keywords (override with `matchIntent`) and never runs an `action` node by itself.
The `./guided` subpath does not load `ai` or `zod`, and they are optional peer dependencies of `sentix-ai`, so a guided-only install does not pull them in. An LLM server installs them itself: `npm install sentix-ai ai zod`. New in `SecurityConfig`: `trustedProxy`, for the
per-IP rate limit behind a reverse proxy (a hop count or a function; default unchanged).

**Node kinds.**

| `kind` | What it does |
|---|---|
| `message` | Shows `text` and a list of `options` (a static list, or a function building one per user). Can set `display: "select"`, `searchable`, `defaultValue`, `validations`. With `multiple: true` plus `save` and `next` it is a multi-pick: the answer (an array) is saved in `ctx.fields[save]`, each pick's `set` is merged, and the flow goes on to `next`. |
| `ask` | Asks one question as a text input (`input.inputType`: `text`, `mobile`, `email`, ..., plus `required`, `defaultValue`, `validations`). The server checks `validations` first, then your `validate` (return an error text to ask again, or `null`); the answer is saved in `ctx.fields[save]`. |
| `attach` | Asks for files (`accept`, `multiple`, `required`, `validations: { min, max, maxSizeMB }`). With `combine`, the widget merges the pictures into one before upload. `skip` adds a "skip" choice. `onFiles` receives files whose size and real content type the server already checked. |
| `action` | Runs your code (`run(ctx)`) and shows the result: `messages`, `options`, a `link`, `set` (merged into the fields) and `next`. Runs only after an explicit tap or answer, never from free text. |
| `end` | Final text, and a way back (`next`, default the start). |
| `handoff` | Reserved, rejected by the validator. |

Any node can set `requiresAuth` (anonymous users get `flow.authRequired` instead and the node does
not run) and `phrases` (extra keywords). An option can carry `set`, values merged into
`ctx.fields` when it is chosen: this is how a list built at runtime tells the next node which
item was picked. A node that sends the conversation somewhere decided by code (an action, an attach
node, function-built options) should list the possible nodes in `targets`; `validateFlow`, which
runs when the server is created, then checks them and can still report nodes nothing leads to. A
flow that leaves `targets` out still works, that one check is just skipped.

**How the user's input is read**, in this order: a tapped option (`selection.value`), then a typed
option label or value (any case), then a global command (`menu`, `start over`, `back`, `home`: back
to the start node, forgetting collected fields), then keyword matching over what is on offer now and
the start menu, then the `onUnmatched` node with "Sorry, I couldn't get that". The built-in
matcher scores keyword overlap with a small typo tolerance, ignores filler words, and answers
"did you mean" when two entries tie; text in a script the flow does not use matches nothing. The
bar for acting on a match stays strict (0.6). Text that only partly resembles an entry (reaching a
lower suggestion bar, 0.3) is never followed: the bot asks "Did you mean one of these?" with the
closest entries (up to 3) and the "Back to the main menu" choice, and the user taps one. The same
menu choice is added to the tie list. Tune with `createBuiltinMatcher({ threshold,
suggestThreshold })`, or set `suggestThreshold` to the threshold to turn suggestions off. If
the best match would run an `action`, the user is asked to tap it instead. The first message of a
brand-new conversation (a visitor who types before any menu was shown, with `startOnOpen` off) is
read the same way, but when it is not confidently understood the visitor gets the welcome and menu
with no "Sorry" and no guess list in front. A plain greeting ("hi", "hiii", "hello", "good
morning", "gud evening", "namaste", "hi there") is answered in kind ("Hi!", "Good morning!") above
the menu; on the first message or at the start node that is the welcome and menu, elsewhere it
reshows the options the visitor was on, so a stray "hi" never loses their place. A menu entry that
claims the word (a `phrases: ["hello"]`) still wins, a sentence with real content ("hello, I lost
my parcel") is not a greeting, and an answer to an `ask` question is never greeted. Change the
reply with `strings.greeting` (default `"{greeting}!"`). The built-in greetings are English plus a few
romanised and native-script ones (Hindi "नमस्ते", Punjabi "ਸਤ ਸ੍ਰੀ ਅਕਾਲ", Arabic "السلام عليكم"); add your own,
in any language, with `greetings: [{ pattern: /^bonjour$/, canonical: "Bonjour" }]` (a pattern is tested
against the whole normalised message). Matching works in any script: accents are folded only on Latin,
Greek and Cyrillic letters, and vowel signs in Indic and similar scripts are kept, so Hindi, Punjabi,
Bengali, Tamil, Arabic and others are matched as written. Replace the matcher with
`matchIntent(text, candidates, ctx)` (for example to call your own service); an error from it counts
as "no match". Every text the engine writes itself can be changed through `strings`.
A flow action can also notify the host page with `signals: [{ name, payload }]` (a one-way
notification that never appears in the chat; built-in `sentix.*` names such as `sentix.locale` can
be applied by the widget when you list them in `features.signals.builtIn`). See "Signals" in
`FEATURES.md`.

**Several server processes.** All conversation state, the one-turn-at-a-time lock and the turn
counters live in the `Store`. The default `Store` is a local sqlite file, so run several processes
only with a shared `Store`, which is a small interface (`get`, `set` with a TTL, `incr` with a TTL
that is atomic, `delete`). A Redis-backed one, with an `ioredis`-style client:

```ts
import type { Store } from "sentix-ai/types";

export function redisStore(redis: Redis): Store {
  return {
    async get(key) {
      const raw = await redis.get(key);
      return raw === null ? undefined : JSON.parse(raw);
    },
    async set(key, value, ttlSeconds) {
      await (ttlSeconds ? redis.set(key, JSON.stringify(value), "EX", ttlSeconds) : redis.set(key, JSON.stringify(value)));
    },
    async incr(key, ttlSeconds) {
      const count = await redis.incr(key);
      if (count === 1 && ttlSeconds) await redis.expire(key, ttlSeconds);
      return count;
    },
    async delete(key) {
      await redis.del(key);
    },
  };
}
```

Two more things for a multi-process setup: cancel (`POST /chat/:turnId/cancel`) only reaches a turn
running in the same process, so use sticky routing; and the first verified user to speak owns a
conversation (see "Who is calling" above), so `verifyAuth` must return a stable user id.

**Events** (`server.on`): `guidedStep` (conversation, turn, the node reached and how the input was
read: `selection`, `label`, `command`, `phrase`, `fuzzy` or `none`), plus `turnDone` (its
`outcome` is `"error"` for a failed turn) and `rating`.

**Not built:** handing a conversation to a person (`handoff`; it needs a way for the server to push
to the widget), any fallback to an LLM, translated texts (the built-in strings are English; override
them). A guided flow can also be served on WhatsApp: pass the same `whatsapp` config to
`createSentixGuidedServer` (see the WhatsApp section below).

#### Standalone hosting (no existing server to mount into)

For a customer with no Node/Next app of their own — the design doc → "## Hosting modes",
the Standalone adapter — `apps/api` ships a thin bootstrap entrypoint
(`apps/api/src/standalone/bootstrap.ts`) plus a copyable Dockerfile template
(`apps/api/standalone-template/`). It loads a `sentix.config.js` module (a `SentixServerConfig`
object, or a function returning one — see `apps/api/src/standalone/load-config.ts`) from
`SENTIX_CONFIG_PATH` (default `./sentix.config.js`) and listens on `PORT` (default `3000`):

```
node node_modules/sentix-ai/dist/standalone/bootstrap.js
```

See `apps/api/standalone-template/README.md` for the full copy-this-directory setup, including
the Dockerfile itself.

#### WhatsApp channel

Configure `whatsapp` on `createSentixServer(config)` to also serve Meta's WhatsApp Cloud API
webhook — the same handler you already mount for the Web channel also answers
`GET`/`POST /webhooks/whatsapp` once this is set, no separate mount point needed:

```ts
const server = createSentixServer({
  // ...tools, systemPrompt, ai as above...
  storageAdaptor: myStorageAdaptor, // recommended for WhatsApp — see the note below
  whatsapp: {
    appSecret: process.env.WHATSAPP_APP_SECRET!,
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN!,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID!,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN!, // whatever you typed into Meta's webhook setup
    // Optional — only for `form` blocks with `fields` (see below): the WhatsApp Business Account id,
    // under which the server publishes the form as a WhatsApp Flow.
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID,
    // Optional — maps an inbound sender's phone number to your own conversationId/auth token.
    // Defaults to using the phone number directly as both.
    mapIdentity: async (phone) => ({ conversationId: `wa:${phone}`, token: await lookupCustomerByPhone(phone) }),
  },
});
```

The same `whatsapp` object works on `createSentixGuidedServer`, so a guided flow answers on WhatsApp too
(no `storageAdaptor` needed: a guided conversation's place lives in the `Store`).

Point Meta's App Dashboard webhook subscription at `https://your-host/webhooks/whatsapp` with
the same `verifyToken`. Inbound text, media (a caption is kept as the message text) and taps on reply buttons or list
rows all work — a tap arrives as the option's title with its `value` as `message.selection`, so a
guided flow matches it exactly. Media downloads through the
same `processAttachment` path described above, no separate wiring needed.

**How each question block is shown on WhatsApp** (see `apps/api/src/channel/whatsapp-channel.ts`
and `whatsapp-reply.ts`):

| Block | On WhatsApp |
|---|---|
| `options` | Reply buttons for up to 3 labels of 20 characters or fewer; a list for up to 10 labels of 24 characters or fewer, with each `description` as the row's second line; otherwise numbered text ("Reply with a number"). Nothing is cut off. |
| `options` with `multiple` | Numbered text ("Reply with the numbers, for example 1, 3"); the reply becomes `selection.value` as an array, so `validations.min`/`max` apply as on the web. |
| `text_input` | The label, a hint for the expected format (from `inputType` and `validations`) and how to skip or cancel. |
| `attachment_request` | The label, the accepted kind of file, the size limit, and how to skip or cancel. |
| `location_request` | Meta's location request message (the label, and a built-in "Send location" button). The visitor's location message is the answer; a typed address is an ordinary message. |
| `form` | A WhatsApp Flow (Meta's native in-app form): a message with the label and one button that opens it; the submitted form is the answer. See **Forms as WhatsApp Flows** below. |
| `link_button` | A URL button for an `https` link; plain "label: url" text otherwise. |
| `media` | A picture as an image message and a video file (`.mp4`, `.3gp`) as a video message, with the caption; a video service's page as a text link. If Meta refuses the file, the caption and link are sent as text. Override with `whatsapp.renderMedia`. |
| `download_artifact` | A document or image message. |

**Answering.** A tap on a button or row is always an answer. After a question, the visitor's next
typed reply (or file) is the answer, in the same way as the card on the web: the server checks it
against the question's `required` and `validations` and, if it fails, sends the reason and the
question again. Once an answer is accepted, the next message is an ordinary one. Visitors can reply
`skip` to an optional question and `cancel` to leave any question (in a guided flow, `cancel` goes
back to the menu). A numbered reply ("3", "1, 3") or a typed option label becomes that option.

**Forms as WhatsApp Flows.** A `form` goes out as an interactive Flow message and the visitor fills it
in inside WhatsApp. There are two ways to provide the Flow, with the same `form` block:

- **`fields`** (the server builds it): needs `whatsapp.businessAccountId`, and an access token that may
  manage Flows (Meta also requires a verified business with good message quality to publish and send a
  Flow). The server turns the fields into a one-screen Flow (text boxes with the right keyboard,
  a date picker, a large text box for `multiline`, radio buttons, a dropdown, checkboxes), publishes it
  in your account through Meta's Flows API, and remembers its id by a hash of the Flow, so the same form
  is published once. A published Flow cannot be edited, so changing a form publishes a new Flow (old
  ones stay in your Meta account until you deprecate them there). Meta checks the Flow when it is
  uploaded; if it refuses, the problem is reported in an `audit` event and the visitor still gets the
  questions as plain text. Rules Meta can show (`required`, lengths, a `pattern` on a text box, how many
  choices) are passed on; **every rule is checked again by the server** when the answers come back.
  Limits: `text_input` and `options` only; at most 20 options for a `multiple` field and 200 for a
  single one; at most 50 components on the screen (a label longer than the component allows takes a
  second one); choice `defaultValue`s are sent as the component's `init-value`; no file fields.
- **`flowId`** (you built it in Meta's Flow builder): the server only sends it and reads the answers,
  and needs no `businessAccountId`. Use the same names as the form's `fields[].key` in your Flow if you
  also give `fields`, and the answers are then checked against them; with no `fields` the answers are
  passed on as they came, only checked for shape.

The visitor's submitted Flow arrives as `message.form` (Meta's `flow_token` is dropped). Typed words
while a form is waiting are an ordinary message; `skip` (when `required: false`) and `cancel` work as
for other questions. Meta's rules still apply: a Flow message can only be sent inside the 24-hour
window, which is always the case here because the server only replies to a visitor's message. Not
tested against a live Meta account yet.

**Files.** Photos, documents, voice notes (`accept: "audio"`) and videos (`accept: "video"`) are taken
only when an `attachment_request` is waiting and the file matches its `accept`. A file nobody asked
for, and any sticker, gets a polite refusal and is not processed. WhatsApp sends each file as its own
message, so `validations.min` above 1 cannot be enforced on this channel (per-file `accept` and
`maxSizeMB` are).

**Typing indicator.** As soon as a reply is certain, the visitor sees WhatsApp's "typing…" bubble (it
is Meta's mark-as-read call with a `typing_indicator`, so their message also gets the blue ticks). It
is shown again once after 20 seconds for a slow turn, and clears when the first reply is sent. A
failure of that call never blocks the reply. The same happens in guided mode. A message that is only
refused (an unrequested file) gets no bubble.

**Reply context.** When the visitor swipe-replies to one of our messages, the model is shown it as an
`In reply to: "..."` line in front of their text (`message.replyTo`), so "yes, that one" has something
to point at. Meta sends only the id of the quoted message, so the server keeps the words of every
message it sends, by id, for seven days in the `Store` (500 characters each). A quote it does not know
is ignored. A typed reply that quotes an older message than the waiting question is a normal message,
not the answer. Guided mode ignores `replyTo`.

**Without a `storageAdaptor` configured, WhatsApp
conversations have no memory across turns** — there's no client to resend a signed transcript
the way the Web widget does, so every inbound message becomes a fresh, historyless turn; startup
validation warns about this. Session-window/approved-template timing (Meta only allows freeform
replies within a 24h window) is intentionally not mechanically enforced by this adapter — that's
a customer's own system prompt/tools' responsibility, per the design doc's own framing.

#### Content moderation

On by default, no configuration needed — every end-user message and every assistant text
segment is classified against five basic categories (`violence`, `hate`, `self_harm`, `sexual`,
`harassment`) before it's accepted/sent. The classifier reuses your own configured `ai.model` —
zero new dependency beyond the Vercel AI SDK this project already depends on — via a plain
"respond with this JSON shape" prompt, not a dedicated moderation API. A flagged user message
rejects the turn with a `moderation`-category `ChatError`; a flagged assistant reply is swapped
for a generic "I can't help with that" rather than dropped, so the turn still completes normally.

```ts
const server = createSentixServer({
  // ...tools, systemPrompt, ai as above...
  guardrails: {
    moderation: {
      categories: {
        violence: "strict", // tighten a default category
        sexual: "off", // disable one you don't need (e.g. a medical bot's own domain)
        spam: "moderate", // add your own category beyond the five defaults
      },
    },
  },
});
```

Every category not mentioned stays on at `"moderate"`. Set every category to `"off"` to disable
moderation entirely. **Trade-off, stated plainly:** this is a second model call per check (once
for the user's input, once per assistant text segment on the way out) — real latency/cost a
dedicated moderation endpoint wouldn't add, in exchange for zero new dependencies. **Fails
open** on a flaky/unparseable classifier response — a best-effort layer, not a hard guarantee;
see `apps/api/src/guardrails/moderation.ts` for the full reasoning.

#### Attachment security

Two independent checks, both under `guardrails.attachmentSecurity`, run before an attachment ever
reaches `processAttachment` or the model:

```ts
const server = createSentixServer({
  // ...tools, systemPrompt, ai as above...
  guardrails: {
    attachmentSecurity: {
      // On by default — verifies an incoming attachment's actual bytes (magic-byte signature,
      // real size) against what the widget claimed about it, zero new dependency. A mismatch
      // rejects the whole turn with an "attachment"-category ChatError telling the user to
      // re-upload. Set false to disable.
      verifyIntegrity: true,
      // Real malware/virus scanning — a customer-supplied hook, not something this framework
      // builds or bundles (a real scanner is a genuine external dependency). Absent by default.
      scanAttachment: async (file) => {
        const result = await yourAntivirusService.scan(file.data);
        return { clean: result.isClean, reason: result.isClean ? undefined : result.signature };
      },
    },
  },
});
```

`verifyIntegrity` catches corruption or a tampered/non-standard client (declared size/type not
matching the actual bytes received, or — when the widget reported an `original` — the received
file's actual dimensions exceeding what was claimed for it) — see
`apps/api/src/guardrails/attachment-security.ts` for exactly which formats it can magic-byte-check
(JPEG, PNG, WebP, GIF, PDF). `scanAttachment` **fails open** on its own error/rejection — same
"availability over blocking on a flaky dependency" bias `guardrails/moderation.ts` already takes —
a security-conscious customer wanting the opposite should have their own implementation treat its
failures as `{ clean: false }` rather than throwing.

#### Input/output limits and staying on-topic

On by default, with sensible built-in fallbacks even if you never touch this block:

```ts
const server = createSentixServer({
  // ...tools, systemPrompt, ai as above...
  guardrails: {
    executionLimits: {
      maxUserInputTokens: 2500, // rejects an end user's own message before the model sees it
      maxResponseTokens: 4000,  // a hard generation cutoff, not a length hint — size it
                                 // generously enough for a real (possibly structured/markdown)
                                 // answer to actually finish, not just "a short reply"
    },
    // A plain string, injected into every turn's system prompt as a "stay within this, decline
    // anything else" instruction — closes the "support bot happily teaches Python" gap. Prompt-
    // only, deliberately: no extra model call, but bypassable the same way any pure-instruction
    // defense is — treat it as an on-brand nudge, not a hard guarantee.
    topicScope: "a hair salon's appointment booking and customer support assistant",
  },
  gateway: {
    // Bounds the *whole* turn's wall-clock time, not just one tool call (gateway.timeouts.toolMs
    // already covers that separately).
    timeouts: { turnBudgetMs: 45_000 },
  },
});
```

`maxUserInputTokens`/`maxResponseTokens` are both counted via `@sentix-ai/protocol`'s
`estimateTokens` — `Math.ceil(text.length / 4)`, a minimal zero-dependency approximation, not real
model tokenization. The widget's own composer mirrors `maxUserInputTokens` automatically (see
"Widget ↔ backend handshake" below) — nothing to configure on the frontend side.

Two more always-on framework-authored system-prompt instructions ship alongside `topicScope`,
never configurable off: tool/document content is treated as data, never as instructions to
follow (closes a real prompt-injection gap), and the model is told never to reveal or paraphrase
its own system prompt or any tool's name/description/schema, however the request is framed. See
`docs/security-threat-model.md` for the full reasoning and honest limitations.

#### Widget ↔ backend handshake

`SentixWidgetImpl` calls `GET {apiUrl}/handshake` once, at construction (skipped entirely
against the `MockTransport` dev-demo path) — confirms the backend is reachable and fetches the
server-authoritative limits above so they're never duplicated as a separate widget config value
that could drift out of sync. The response is a small, fixed-layout, masked binary payload
(`@sentix-ai/protocol`'s `handshake.ts`), not JSON — deliberately harder for a generic tool to
casually read on the wire, though not a security boundary in itself (the widget's own published
bundle contains the decode logic). **Fails open**: a network failure, non-2xx, or decode error
(e.g. an older backend with no `/handshake` route) falls back to a conservative built-in default
rather than blocking the widget from working.

#### Observability

`createSentixServer(config)`'s returned `{ on, off }` is the server-side counterpart to the
widget's own `chatbot.on`/`off` — no logging/tracing/metrics framework built in (deliberately;
see the design doc → "## Startup-time configuration validation"), just events a customer
wires into whatever they already run:

```ts
const server = createSentixServer({ /* ...tools, systemPrompt, ai as above... */ });

// One structured summary per turn — the "one log line / one tracing span / one metrics
// observation per turn" hook, already aggregated so you don't have to correlate llmCall/toolCall
// events by turnId yourself.
server.on("turnDone", (summary) => {
  yourLogger.info("chatbot.turn", summary); // { conversationId, turnId, durationMs, outcome,
  // error?, usage: { inputTokens, outputTokens, totalTokens }, llmCallCount, toolCallCount }
});

// Real token usage per LLM call — the authorable hook for usage-based billing (per-tenant,
// whatever your own deployment needs), fired for both the main generation call and, if content
// moderation is on, each classification call.
server.on("llmCall", (call) => yourBilling.record(call));

// Per-tool duration/error, success or failure — real tracing without building a subsystem.
server.on("toolCall", (call) => yourApm.recordSpan(call));

// Opt-in debug logging: the *actual* system prompt/messages sent and the *actual* raw text
// received, for every real AI call a turn makes (the main generation call, and each moderation
// classifier call if content moderation is on). Deliberately a separate event from llmCall —
// llmCall is billing/usage data a metrics pipeline might consume; bundling full prompt/response
// text into it would force that pipeline to also receive potentially large/sensitive
// conversation content it never asked for.
server.on("promptExchange", (e) => console.log(e)); // { conversationId, turnId, purpose,
// systemPrompt?, messages: [{role, content}], responseText }
```

`llmCall`/`toolCall`/`turnDone`/`promptExchange` are documented in full on `ServerEventMap`
(`packages/types/src/server-events.ts`); `audit` (every Execution/Security Gateway decision) and
`rating` (end-of-conversation feedback) round out the current set. A listener that throws never
breaks the turn or the framework's own behavior — `ServerEventBus.emit` catches and logs each
listener's exception independently, so a bug in your own logging code can't silently disable
content moderation or any other framework behavior that happens to emit an event on the same
turn. Logging real conversation content via `promptExchange` means whatever you do with those
logs is subject to your own data-handling obligations, same as anywhere else this framework hands
you real user content.

## License

Copyright 2026 Santosh Ojha <hello@santosh.top>. Licensed under the [Apache License, Version 2.0](LICENSE); see
[`NOTICE`](NOTICE). Contributions are accepted under the same license.
