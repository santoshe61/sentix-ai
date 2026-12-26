---
"sentix-ai": minor
---

Rich text in messages: light Markdown plus a `[text]{.class}` span (`muted`, `red`, `green`, `blue`, `badge`, combinable), H1 to H3 headings, taught to the model in the system prompt, cleaned on the server and turned into WhatsApp marks. Colours, badge, heading sizes and hint style are documented CSS variables. **Breaking for custom CSS:** the widget's CSS variables `--cb-*` are renamed to `--sentix-*` (no alias), and a host `.cb-root { ... }` override now wins whatever the load order.
