---
"sentix-ai": minor
---

New generic `signal` event: one-way notifications from the backend to the host page, with a payload your application defines. Flows send them with `ActionResult.signals`, tools with a `signals` array in their output. The widget delivers them as `SignalEvent` (use `widget.on("SignalEvent", ...)` or the typed `widget.onSignal(name, ...)`). Names starting with `sentix.` are built-ins the widget applies only when you list them in `features.signals.builtIn`: `sentix.locale` switches the language for later turns and `sentix.auth` signs the user out. The server now sends `sentix.auth` `{ isAuth: false }` when `verifyAuth` rejects a token the client sent.

**Breaking:** the `authentication` stream event and the widget's `AuthenticationEvent` are removed; listen for `sentix.auth` through `SignalEvent` instead (it also fires, with `origin: "widget"`, when you call `setAuth()`).
