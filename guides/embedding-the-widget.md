# Embedding the widget in any kind of app

The widget is one self-contained script (`chatbot.min.js`). It injects its own CSS, has no
runtime dependency on your page's framework, and talks to a backend over HTTPS. That is all it
needs, so the same widget works in a plain HTML page, a server-rendered site, a CMS theme, a
single-page app (React, Vue, Angular, Svelte, ...) or a micro-frontend shell. This guide shows
each, then the parts that are the same everywhere: authentication, links, events, security and
the backend.

What the widget needs from your page: a way to load one script, a `connection.apiUrl` that
points at a backend speaking the Chat Protocol (this project's backend, or your own), and
optionally a place to put it (floating by default, or inside an element you choose).

There is no npm `import` for the widget itself: it ships as a script that sets
`window.Chatbot`. The npm package `sentix-ai` is the *backend* (and carries the built widget
file).

## 1. Loading the script

### Plain HTML, server-rendered pages, CMS themes

One script tag, version-pinned and integrity-checked (the hash is in
`dist/chatbot.min.js.sri` in the package and in each release's notes):

```html
<script src="https://cdn.jsdelivr.net/npm/sentix-ai@<version>/dist/chatbot.min.js"
        integrity="sha384-..." crossorigin="anonymous"></script>
<script>
  new window.Chatbot({
    identity: { name: "Support" },
    connection: { apiUrl: "https://bot.example.com" },
  });
</script>
```

A page that is rendered by PHP, Rails, Django, Java, .NET, WordPress or anything else can
include exactly this. The backend does not have to be in the same language: it only has to be
reachable over HTTPS (see section 6). Self-hosting the file instead of using a CDN is fine:
copy `dist/chatbot.min.js` from the package and serve it yourself, keeping the same
`integrity` attribute.

### Single-page apps and bundlers

Load the script once, on demand, and create the widget after it is there. A small loader that
works in any framework:

```ts
let loading: Promise<void> | null = null;

export function loadWidgetScript(src: string, integrity: string): Promise<void> {
  if ((window as any).Chatbot) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.integrity = integrity;
    script.crossOrigin = "anonymous";
    script.onload = () => resolve();
    script.onerror = () => { loading = null; reject(new Error("widget script failed to load")); };
    document.head.appendChild(script);
  });
  return loading;
}
```

Treat a failed load as "the page works without the chat": catch the rejection and do nothing.
A blocked script, an offline visitor or a failed integrity check must never break your app.

### Where it appears

- **Floating (default):** a launcher button and a popup in a corner of the page.
- **Embedded:** the widget fills an element you choose, for a help page or a side panel:

  ```js
  new window.Chatbot({
    identity: { name: "Support" },
    connection: { apiUrl: "https://bot.example.com" },
    appearance: { mode: "embedded", autoInit: false },
  }).mount("#support-chat");
  ```

  The target element needs a height (the widget fills 100% of it).

## 2. Lifecycle in a component framework

The rule in every framework: create the widget when your component mounts, call
`widget.destroy()` when it unmounts. `destroy()` removes the widget's DOM, cancels in-flight
turns and clears the listeners you added with `on()`. Skipping it leaves a duplicate widget
behind each time your router remounts the component.

**React**

```tsx
useEffect(() => {
  let cancelled = false;
  let widget: any = null;
  loadWidgetScript(SRC, INTEGRITY).then(() => {
    if (cancelled) return;
    widget = new (window as any).Chatbot({
      identity: { name: "Support" },
      connection: { apiUrl: API_URL },
    });
    widget.setAuth(currentToken());
  }).catch(() => { /* the app works without the chat */ });
  return () => { cancelled = true; widget?.destroy(); };
}, []);
```

**Vue** does the same in `onMounted` / `onBeforeUnmount`, **Angular** in `ngAfterViewInit` /
`ngOnDestroy`, **Svelte** in `onMount` and its returned cleanup. Mount once at the app shell
level (not inside a page component) so the conversation survives route changes.

**Micro-frontends or several apps on one page:** create one widget in the shell and share the
instance; two widgets on one page will fight over the same launcher position.

## 3. Authentication

The widget never inspects a token: it stores whatever you pass to `setAuth(token)` and sends
it with every turn. Your backend's `verifyAuth(token)` decides who the user is, so the
token can be a JWT, a session id, an opaque string or an object. `null` means anonymous.

- Call `widget.setAuth(token)` after creating the widget, and again whenever your app's
  login state changes (login, logout, token refresh).
- A conversation belongs to the user who authenticated in it. When the user changes (login,
  logout, a different account), call `widget.resetConversation()` so the next conversation
  starts clean; the server refuses a conversation that belongs to someone else.
- Never trust `authUser` claims from the browser: verify the token in `verifyAuth`, on the
  server, every time.

Plain HTML app with a cookie session? Either mount the backend on the **same origin** and let
`verifyAuth` read the cookie, or have your page render a short-lived token into the page and
pass it to `setAuth`.

## 4. Links the bot shows

A bot message can contain a `link_button` (and rich-text links). The widget only opens
`https:` URLs and same-origin paths, always with `rel="noopener noreferrer"`. A flow or tool
can ask for the same tab with `newTab: false`; the default is a new tab.

`newTab: false` is an ordinary same-tab navigation, i.e. a full page load in a single-page
app, which destroys the running widget. To route a bot link through your own router instead (no
reload, the widget and conversation kept), listen for `LinkEvent`, which fires when the visitor
clicks a bot link, before the browser follows it:

```ts
widget.on("LinkEvent", (link) => {
  // link.url is already safe: an https: URL or a same-origin path such as "/login".
  if (!link.url.startsWith("/")) return;   // let external links open normally
  link.preventDefault();                    // stop the full page load
  router.navigate(link.url);                // your router
});
```

The listener runs synchronously (a browser follows a link in the same tick, so it cannot wait).
It is not fired for Ctrl/Cmd/Shift/Alt clicks or non-primary buttons, which keep the browser's own
behaviour ("open in new tab"). A listener that throws is logged and the link is followed.
`widget.on(...)` listeners are removed by `widget.destroy()`.

## 5. Listening to the widget (analytics, logging, custom behaviour)

```js
widget.on("TextEvent", ({ content, source }) => track("chat_message", { source }));
widget.onSignal("sentix.auth", ({ payload, origin }) => { /* auth changed; origin says who raised it */ });
widget.onSignal("sentix.locale", ({ payload }) => storeLanguage(payload.locale));
widget.on("ErrorEvent", (error) => report(error));
```

**Signals** are the general way for your backend to tell the page something that is not a chat
message (the language changed, the session ended, anything you define): see "Signals" in
`FEATURES.md`. To let the widget apply the built-in ones itself, list them:
`features: { signals: { builtIn: ["sentix.locale", "sentix.auth"] } }`. With `sentix.auth` listed, a
server that rejects an expired token signs the user out in the widget; either way, listen for it to
send the visitor to your login page.

Some events are mutable and awaited so you can change what happens next, for example
`FormEvent` with `stage: "answered"` lets you compress or replace uploaded files before they
are sent. See `FEATURES.md` for the full list.

Control methods you can call from any code: `openWindow()`, `closeWindow()`, `toggleWindow()`,
`setMode("floating" | "embedded")`, `enterFullscreen()`, `exitFullscreen()`,
`resetConversation()`, `endConversation()`, `sendMessage(text)`, `destroy()`.

## 6. The backend, for any stack

The widget needs one HTTPS base URL (`connection.apiUrl`). Pick the hosting that matches your stack:

| Your stack | How to host the backend |
|---|---|
| Node server (Express, Fastify, Koa, plain `http`, Next.js custom server) | Mount `createChatbotServer(...).handler`, a plain `http.RequestListener`, inside it. It reads the request body itself, so mount it **before** any body-parsing middleware. |
| Anything else (PHP, Python, Java, Ruby, .NET, static hosting) | Run the backend as its own process using the standalone bootstrap and the Docker template (`apps/api/standalone-template/`), and put it behind your reverse proxy or on its own subdomain. Your app and the bot only share a token or a cookie domain. |
| Serverless / edge | Run the standalone process on a container platform; the handler needs long-lived streaming responses. |

Express example (mount before `express.json()`):

```ts
app.use("/api/chatbot", (req, res) => server.handler(req, res));
app.use(express.json());
```

Express strips the mount prefix, so `POST /api/chatbot/chat` reaches the handler as `/chat`,
which is what it routes on. Set `connection.apiUrl` to `https://your-host/api/chatbot`.

## 7. Security checklist (all app types)

- **CORS / origins:** if the page and the backend are on different origins, set
  `security.allowedOrigins` on the server to your page's origin (fail-closed in production if
  unset). Same origin needs nothing.
- **CSP:** allow the script source (`script-src`, your CDN or your own host) and the API
  (`connect-src`). If your flows use images or video, also allow `img-src` and `media-src`
  (and `frame-src` for embedded video providers).
- **Integrity:** always pin the version and the `integrity` hash; update both together on upgrade.
- **Tokens:** pass the minimum the server needs; the widget forwards it as-is on every turn.
- **Never** put provider API keys or tool credentials on the page: they belong on the server.

## 8. Quick troubleshooting

- *Nothing appears:* the script failed to load (check the Network tab and CSP), or an
  embedded `mount()` selector matches nothing (it throws).
- *Two chat launchers:* the widget was created twice; call `destroy()` on unmount, or create
  it once in the app shell.
- *Turn fails with a network error from another origin:* `security.allowedOrigins` or a proxy
  rule is missing.
- *Login does not carry over:* call `setAuth(token)` after login and `resetConversation()`
  when the account changes.
