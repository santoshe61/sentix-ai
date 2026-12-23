---
"sentix-ai": patch
---

WhatsApp now shows "typing…" while a reply is prepared (also in guided mode) and understands swipe-replies: the model sees the quoted message as an `In reply to: "..."` line. The protocol's `UserMessage` gains an optional `replyTo: { content }`. The widget's demo status label "Thinking…" is now "Typing…".
