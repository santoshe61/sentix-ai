---
"sentix-ai": minor
---

New `LinkEvent` widget event: fires when the visitor clicks a link the bot shows, before the browser follows it. Call `preventDefault()` in a listener to route the link through your own router (for example in a single-page app) instead of a full page load.
