# sentix-ai

## 0.3.0

### Minor Changes

- c02f099: Guided: new `legacyMediaFallback` option sends `media` blocks as text to widgets that predate them (the widget and WhatsApp now declare support through `ChatTurnRequest.uiKinds`). New `primaryLanguage(tag)` helper in `sentix-ai/protocol`. Signals are no longer replayed when a stream resumes.
- c02f099: Widget: `init(overrides)` now repaints a running widget (language/appearance changes show without a reload); new `reInit()`, `isMounted()` and `destroy({ keepListeners, resetConversation })`. Guided flows: `message` nodes accept `optionsLabel` for a card heading that follows the language an action just set.

### Patch Changes

- c02f099: Widget: embedded YouTube videos now play (the player frame sends the page origin as referrer; YouTube refused to start with none). A YouTube video with no `poster` shows YouTube's thumbnail; custom `media.providers` can supply one with the new optional `posterUrl(url)`. If you set a CSP, allow `img-src https://i.ytimg.com`.
- @sentix-ai/protocol@0.3.0
  - @sentix-ai/types@0.3.0

## 0.2.0

### Minor Changes

- Everything now says Sentix; only the top-level name is `SentixAI`. Renamed `window.Chatbot` to `window.SentixAI`, `createChatbotServer` to `createSentixServer`, `createGuidedServer` to `createSentixGuidedServer`, `defineTool` to `defineSentixTool`, the types `ChatbotWidget`, `ChatbotConfigOptions`, `ChatbotServerConfig`, `ChatbotServer` to `SentixWidget`, `SentixConfigOptions`, `SentixServerConfig`, `SentixServer`, the widget file to `dist/sentix.min.js`, the command to `sentix-standalone`, `CHATBOT_CONFIG_PATH` to `SENTIX_CONFIG_PATH` (default `./sentix.config.js`), and the data folder to `.sentix/`. The old names are removed with no aliases; see CHANGELOG.md. New README "API reference" section.
- Widget header now has two buttons, maximize and close. Close asks "Hide popup or End chat" (`features.showEndChatOnClose`, default `true`; `false` just hides), and End chat can ask "Keep chatting or End chat" first (`features.confirmBeforeEndingChat`, default `false`; replaces `confirmEndChat`, still honoured but deprecated). After a chat ends the popup hides itself `features.closeDelayAfterEnd` seconds later (default 3, after the rating is submitted). The launcher icon (`appearance.chatIcon`) and the bot avatar (`identity.avatar`) take an image URL or inline SVG. All remaining widget copy (button titles, placeholders, rating text, dialog text) is overridable through `i18n.strings`. The composer shows hover and focus feedback. Messages, the typing dots, the popup and fullscreen now animate (`appearance.animations`, off for visitors who prefer reduced motion), and bubbles have a small tail pointing at their sender.
- 999cae4: Guided mode can follow the user's language. `strings` can be a function called every turn (`({ locale, authUser, conversationId }) => Partial<GuidedStrings>`). Every piece of flow text (`message.hint`, `ask.prompt` and `input`, `attach.prompt` / `hint` / `skip.label`, `locate.prompt` / `hint`, `end.text` / `hint`, `authRequired.text` / `linkLabel`) can be a function of the turn's context. New `commands` option adds your own "back to the start" phrases. New `describeIssue` hook words the message of an answer that broke its question's own rules (a minimum length, a pattern, a file limit) per turn, from the issue's stable `code` and its `limit`. On WhatsApp, `resolveLocale(phone)` gives the turn a language, and `words(context)` translates the channel's own words (list button, "Reply with a number.", skip / ok / cancel, form and file instructions); a reply is read against the translated word and the English one. See `guides/localising-a-guided-flow.md`.
- 999cae4: New `LinkEvent` widget event: fires when the visitor clicks a link the bot shows, before the browser follows it. Call `preventDefault()` in a listener to route the link through your own router (for example in a single-page app) instead of a full page load.
- 999cae4: New `media` block: show pictures and videos in a conversation. A guided flow adds `media: [{ type: "image" | "video", url, caption?, poster?, fallback? }]` to a `message` node (or an action's result), and a tool returns it as a `ui` block. The web widget shows pictures (tap for a larger view), video files with controls, and YouTube/Vimeo players that load only after a tap; add your own video services with `media.providers` and limit hosts with `media.allowedHosts`. WhatsApp sends images and `.mp4` videos as media messages (a text link otherwise, and as a fallback if Meta refuses the file); `whatsapp.renderMedia` lets you send them yourself. Addresses must be `https`; a bad block is replaced by its `fallback` text, never an error. See `guides/images-and-video.md`.
- f5a89ab: **Breaking for custom CSS:** the widget's CSS classes `cb-*` (e.g. `.cb-root`, `.cb-dark`) are renamed to `sentix-*`, with no alias. Update any host stylesheet selectors.
- 999cae4: New generic `signal` event: one-way notifications from the backend to the host page, with a payload your application defines. Flows send them with `ActionResult.signals`, tools with a `signals` array in their output. The widget delivers them as `SignalEvent` (use `widget.on("SignalEvent", ...)` or the typed `widget.onSignal(name, ...)`). Names starting with `sentix.` are built-ins the widget applies only when you list them in `features.signals.builtIn`: `sentix.locale` switches the language for later turns and `sentix.auth` signs the user out. The server now sends `sentix.auth` `{ isAuth: false }` when `verifyAuth` rejects a token the client sent.
  
  **Breaking:** the `authentication` stream event and the widget's `AuthenticationEvent` are removed; listen for `sentix.auth` through `SignalEvent` instead (it also fires, with `origin: "widget"`, when you call `setAuth()`).

### Patch Changes

- The widget is built with Vite 8 (still on Preact 10) and the package with TypeScript 7. The `zod` peer range is now ^4.6.7, because earlier 4.x releases can exhaust memory validating oversized collections; `ai` stays ^7.0.84 (tested against 7.1). Development tooling (Vite 8) no longer carries the open Vite, esbuild and undici advisories.
- 999cae4: Guided mode now matches text in any script. Accent folding applies only to Latin, Greek and Cyrillic letters, so Hindi, Punjabi, Bengali, Tamil, Arabic and similar text is no longer mangled (vowel signs used to be deleted, so different words compared equal). New `greetings` option adds your own greetings; Hindi, Punjabi and Arabic greetings are built in.
- @sentix-ai/protocol@0.2.0
  - @sentix-ai/types@0.2.0

## 0.1.0

### Minor Changes

- 90c468e: Guided flows: `authRequired` gains `reshow` (set `false` to show only the login link instead of drawing the menu again under it) and `newTab` (set `false` to open the login page in the same tab). Defaults keep the previous behaviour.
- 90c468e: New optional `hint`: a muted second line under any question block (text input, options, file, location, form and each form field) and on `text` events. Guided flows take it on `message`, `end`, `attach`, `locate` nodes, `ask` `input` and `ActionResult`. Display-only; WhatsApp sends it as its own line.
- 90c468e: Prefilled answers are checked and easier to accept: a `defaultValue` that fails the block's own `validations` is now refused, a single-choice list with a default gets a Confirm button, WhatsApp names the suggestion (reply `ok` to accept; Flow choices get `init-value`), and the model is told to prefill from what it already knows.
- 90c468e: Rich text in messages: light Markdown plus a `[text]{.class}` span (`muted`, `red`, `green`, `blue`, `badge`, combinable), H1 to H3 headings, taught to the model in the system prompt, cleaned on the server and turned into WhatsApp marks. Colours, badge, heading sizes and hint style are documented CSS variables. **Breaking for custom CSS:** the widget's CSS variables `--cb-*` are renamed to `--sentix-*` (no alias), and a host `.cb-root { ... }` override now wins whatever the load order.

### Patch Changes

- @sentix-ai/protocol@0.1.0
  - @sentix-ai/types@0.1.0

## 0.0.2

### Patch Changes

- fc18500: Bug fixes. The widget now sends its guided start turn and shows its greeting when a floating window starts open, and a greeting you set in `i18n.strings.greeting` is no longer dropped with `startOnOpen`. WhatsApp button and list taps and media captions now reach the bot. The model remembers the questions and files the bot showed (stored or signed as a short note). The package ships its own `dist/chatbot.min.js` (pin that file and its `.sri` for SRI), so jsDelivr no longer minifies it. `ai` and `zod` are now optional peer dependencies: a guided-only install no longer pulls them in, and an LLM server installs them itself (`npm install sentix-ai ai zod`).
- 8b7a2c4: Breaking (0.0.2 is unpublished, so no compatibility shim): one set of keys for every question, in LLM tools, guided nodes and the widget. `text_input`, `options` and `attachment_request` take `required` (default `true`), `defaultValue` and a flat `validations` object (`pattern`, `min`, `max`, `step`, `minLength`, `maxLength`, `maxSizeMB`); the old flat `min`/`max`/`step`/`minLength`/`maxLength`/`pattern` and `maxFiles`/`maxSizeMB` keys are gone (`maxFiles` is `validations.max`). `options` gets `display: "select"` (a dropdown with its own Submit), `searchable` (type-to-filter combobox) and, with `multiple`, removable pills; `selection.value` is now `string | string[]`; `link_button` gets `display: "button" | "text"`; a guided `message` node can be `multiple` (with `save` and `next`). The widget keeps Submit disabled until the answer is valid, and the server re-checks every answer against the question it sent (guided node, or the last question card of an LLM conversation, marked by the new `message.answer`); a refused answer gets the reason and the question again, without calling the model. `FormEvent` `answered` now fires first, is awaited and may change `value`/`files` (new answer type `"file"`). New `validateAnswer` and `effectiveTextValidations` in `@sentix-ai/protocol`.
- bb80f1c: New question type: `form` (`{ kind, label, fields, cta?, required? }`), several questions answered in one step. Each field is a `text_input` or `options` block with a `key`; the answers arrive as `message.form` and the server checks every field against its own rules. The widget shows one card with a single Submit; WhatsApp shows it as a native WhatsApp Flow, built and published from `fields` (needs the new optional `whatsapp.businessAccountId`) or sent from a `flowId` you built in Meta's Flow builder. Form answers are kept out of every server event.
- 30f4662: WhatsApp now answers questions properly. A typed reply or a file sent after a question counts as the answer and is checked against the question's `required` and `validations`; "skip" and "cancel" work; option lists show their descriptions, long or multiple-choice questions go out as numbered text ("reply 1, 3"), and `link_button` is sent as a URL button. Files are taken only when asked for, and `accept` gains `"audio"` and `"video"`. `createGuidedServer` accepts the same `whatsapp` config, so a guided flow also runs on WhatsApp.
- bb80f1c: New question type: `location_request` (`{ kind, label, required? }`). The visitor's answer arrives as `message.location: { latitude, longitude, name?, address? }`, checked by the server against the question it sent. The widget shows a "Share my location" card (browser geolocation, a typed-address fallback, "Skip" when optional), WhatsApp sends Meta's own location request message and reads the visitor's location message, and guided flows get a `locate` node. Coordinates are written into the model's text and the stored history, and kept out of every server event.
- 30f4662: WhatsApp now shows "typing…" while a reply is prepared (also in guided mode) and understands swipe-replies: the model sees the quoted message as an `In reply to: "..."` line. The protocol's `UserMessage` gains an optional `replyTo: { content }`. The widget's demo status label "Thinking…" is now "Typing…".
- @sentix-ai/protocol@0.0.2
  - @sentix-ai/types@0.0.2
