# Localising a guided flow

A guided flow talks to people in their own words, so everything the bot says can follow the
user's language: your flow's own text, the engine's built-in sentences, the controls the
WhatsApp channel adds, and the way free text is understood. The library ships **no translation
catalogs**. It gives you the places to plug yours in, and you decide where the language comes
from (a browser setting, a saved preference, a phone number lookup).

The examples use Hindi, but nothing is specific to a language, an industry or an application.

## 1. Where the language comes from

Every turn carries an optional `locale`, a short BCP-47-style tag such as `"hi"` or `"en-IN"`:

- **Web widget:** `i18n.locale` in the widget config, sent with every turn. It **defaults to
  `navigator.language`**, so on the web `ctx.locale` is always present, even if the user never
  chose a language. If you must tell "the user chose this" from "the browser says so", set
  `i18n.locale` yourself or keep your own record (for example by `ctx.authUser`).
- **WhatsApp:** WhatsApp sends no locale. Give the server a lookup:
  `whatsapp.resolveLocale: (waPhoneNumber) => string | undefined` (it may be async). A throw or a
  value that is not a valid tag means "no locale" for that message.
- **Your own channel:** whatever your `ChannelAdapter` puts in `ChatTurnRequest.locale`.

`primaryLanguage(tag)` (from `sentix-ai/protocol`) turns `hi-IN` into `hi`, so you can pick a catalog
from the full tag the browser sends. Use it in the functions below, or match the full tag yourself
when your catalogs are per region.

## 2. Your flow's text: `ctx.locale`

Every piece of text a flow author writes can be a plain string or a function of the turn's
context, sync or async (`Localizable`):

```ts
const t = (ctx: GuidedContext<User>, en: string, hi: string) => (ctx.locale?.startsWith("hi") ? hi : en);

const flow: GuidedFlow<User> = {
  start: "start",
  onUnmatched: "start",
  authRequired: {
    text: (ctx) => t(ctx, "Please log in.", "कृपया लॉग इन करें।"),
    linkLabel: (ctx) => t(ctx, "Log in", "लॉग इन"),
    linkUrl: "/login",                       // a URL is not text: it stays a plain string
  },
  nodes: {
    start: {
      kind: "message",
      text: (ctx) => t(ctx, "How can I help?", "मैं कैसे मदद करूँ?"),
      hint: (ctx) => t(ctx, "Pick one.", "एक चुनें।"),
      options: (ctx) => [{ label: t(ctx, "Photos", "फ़ोटो"), value: "photos", next: "photos" }],
    },
    photos: {
      kind: "attach",
      prompt: (ctx) => t(ctx, "Send photos", "फ़ोटो भेजें"),
      hint: (ctx) => t(ctx, "Up to 3.", "अधिकतम 3।"),
      skip: { label: (ctx) => t(ctx, "Skip", "छोड़ें"), next: "start" },
      accept: "image",
      onFiles: async () => ({ messages: ["ok"], next: "start" }),
    },
    // ask.prompt, ask.input (a function returning the whole input shape), locate.prompt / hint,
    // end.text / hint and message.hint work the same way.
  },
};
```

Rules:

- A function runs every time the text is shown, so one conversation can show two languages on
  two turns.
- A function that throws, or returns something that is not a string, fails the turn like any other
  flow callback: the user gets the generic apology (`strings.actionFailed`) and keeps their place.
- `validateFlow` checks strings at boot and skips functions (it cannot run them). A static `linkUrl`
  is always checked.
- For `authRequired`, `ctx.authUser` is `undefined` (the visitor is anonymous).
- **Option labels are what users type and tap.** Build `options` as a function of `ctx` so the
  labels follow the language; keep each option's `value` language-independent. Give each option
  `phrases` in the languages you serve (native script and romanised) so typed text matches.
- The menu's own "go back" entry is part of the engine strings (next section).

Language kept out of `ctx.fields`: the built-in "menu" choice clears `ctx.fields`, so do not store
the chosen language there. Keep it in your own store, keyed by `ctx.conversationId` or
`ctx.authUser`, and read it in your functions.

## 3. The engine's own sentences: `strings` as a function

The engine writes a few sentences itself (did-you-mean, "I couldn't get that", the menu entry,
errors). Pass a function instead of an object and it is called at the start of every turn:

```ts
createSentixGuidedServer({
  flow,
  strings: async ({ locale, authUser, conversationId }) => {
    const language = (await savedLanguage(authUser, conversationId)) ?? locale;
    return language?.startsWith("hi") ? HINDI_STRINGS : {};   // a Partial<GuidedStrings>
  },
});
```

- Context: `{ locale, authUser, conversationId }`, async allowed.
- The result is merged over the English defaults; a missing or empty key keeps the default.
- A resolver that throws never fails the turn: the defaults are used and the error is logged.
- The resolver runs before the turn (so even the "I'm still working on your previous message"
  refusal is in the user's language). Only a failure that happens before the engine runs (a request
  that fails validation, an unexpected server error) can only use the defaults or the plain-object
  form.
- Keys: `unmatched`, `disambiguate`, `suggest`, `greeting` (with `{greeting}`), `actionFailed`,
  `busy`, `conversationMismatch`, `menuLabel`, `invalidAnswer`, `tooManyFiles`, `fileTooLarge`,
  `optionsLabel`, `confirmQuestion`.

### Messages for answers that break a rule

When an answer breaks one of its question's own rules (a minimum length, a pattern, a file that is
too large, ...) the engine says why in English by default. Word it yourself, per turn, with
`describeIssue`:

```ts
createSentixGuidedServer({
  flow,
  describeIssue: (issue, { locale, block }) => {
    if (locale !== "hi") return undefined;                 // undefined keeps the default wording
    switch (issue.code) {
      case "minLength": return `कम से कम ${issue.limit} अक्षर लिखें।`;
      case "maxSizeMB": return `हर फ़ाइल ${issue.limit} MB से छोटी हो।`;
      case "required":  return "यह ज़रूरी है।";
      default:          return undefined;
    }
  },
});
```

The issue has a stable `code` (`required`, `type`, `pattern`, `min`, `max`, `step`, `minLength`,
`maxLength`, `maxSizeMB`, `option`) and, where the rule has a value, its `limit`. The second argument is
the turn's context plus the `block` that was asked, so a `min` on a number can be told from a `min` on a
number of files. It covers text answers, choices, file requests and the location check. An `ask` node's own
`validate` function returns its own text and is not affected. A hook that throws falls back to the default
wording.

## 4. Understanding what people type

Free text is matched in **any script**. Accents are folded only on Latin, Greek and Cyrillic letters
("café" matches "cafe"); in Devanagari, Gurmukhi, Bengali, Tamil, Arabic and other scripts the
vowel signs are part of the word and are kept. Typical setup:

- **Phrases per option**, in the scripts your users write: `phrases: ["बिल", "bill", "bil bhugtan"]`.
  Several languages can sit on one option.
- **Stop words** are English by default; pass `createBuiltinMatcher({ stopWords })` your own list,
  through `matchIntent`, for the filler words of your languages.
- **Greetings:** built in for English, a few romanised words, Hindi, Punjabi and Arabic. Add your
  own, in any language, with `greetings: [{ pattern: /^bonjour( tout le monde)?$/, canonical: "Bonjour" }]`.
  A pattern is tested against the whole message after normalisation (lower-case, punctuation
  turned into single spaces), so anchor it with `^` and `$`. A pattern with the `g` or `y` flag is
  ignored.
- **"Go back to the start" words:** `commands: ["मुख्य मेनू", "menu principal"]` adds to the built-in
  English ones (`menu`, `main menu`, `start over`, `restart`, `back`, `home`). A list of several
  languages is fine. They also work as a way out of a question.

## 5. Telling the page the language changed

When the language is chosen inside the chat (a "Change language" node), the page often needs to
know, to remember it. A flow action sends a **signal**:

```ts
run: async (ctx) => {
  await saveLanguage(ctx, "hi");
  return { messages: ["भाषा बदल दी गई।"], signals: [{ name: "sentix.locale", payload: { locale: "hi" } }], next: "start" };
},
```

On the page, either let the widget apply it, or listen yourself, or both:

```js
new window.SentixAI({
  /* ... */
  features: { signals: { builtIn: ["sentix.locale"] } },  // later turns now carry the new locale
});
widget.onSignal("sentix.locale", ({ payload }) => localStorage.setItem("language", payload.locale));
```

See "Signals" in `FEATURES.md`. The widget's own interface texts (placeholder, buttons) are set with
`i18n.strings`, a separate list.

## 6. WhatsApp's own words

On WhatsApp the channel adds words of its own around your text: the "Choose" button of a list,
"Reply with a number.", `skip` / `ok` / `cancel`, "Okay, I've cancelled that.", file and form
instructions. A translated flow would otherwise show English controls under translated text.

```ts
createSentixGuidedServer({
  flow,
  whatsapp: {
    /* appSecret, accessToken, ... */
    resolveLocale: (phone) => lookupLanguage(phone),
    words: ({ locale }) =>
      locale === "hi"
        ? {
            skipWord: "छोड़ें", acceptWord: "ठीक", cancelWord: "रद्द",
            listButton: "चुनें",
            replyWithNumber: "एक नंबर लिखें।",
            cancelled: "ठीक है, रद्द कर दिया।",
            exitRequired: (cancel) => `रोकने के लिए ${cancel} लिखें।`,
          }
        : {},
  },
});
```

- `words(context)` receives `{ locale, waPhoneNumber, conversationId, token }` once per inbound
  message (the verified user is resolved later, inside the turn). Return only what you want to change;
  the rest stays English. The full list and the exact English defaults are the `WhatsAppWords` type.
  Phrases with arguments are functions, because word order differs between languages.
- **A reply is read against the translated word and the English one**, so a user who types `cancel`
  is never trapped.
- **Meta's limits apply to translated text:** a reply-button title is 20 characters, a list row title
  24 (the `listButton` text is cut to 24), its description 72. Translated words are often longer
  than English: test your labels.
- A form sent as a WhatsApp Flow bakes the submit label into the published Flow, so each language
  gets its own Flow (published once, then reused).

## 7. Checklist

- [ ] `locale` reaches the turn on every channel you serve (widget `i18n.locale`, `whatsapp.resolveLocale`).
- [ ] Flow text is a function of `ctx` wherever it is shown; option labels follow the language;
      `value`s do not.
- [ ] `strings` is a function (or an object) with the engine's sentences, and `describeIssue` words rule messages.
- [ ] `phrases` cover the scripts your users type; `greetings` and `commands` added.
- [ ] A language-change node sends `sentix.locale`; the page lists it in `features.signals.builtIn`
      or stores it.
- [ ] WhatsApp: `resolveLocale` and `words` set; labels checked against Meta's limits.
- [ ] A test per language walks the main path and checks no English is left.
