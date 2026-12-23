---
"sentix-ai": patch
---

WhatsApp now answers questions properly. A typed reply or a file sent after a question counts as the answer and is checked against the question's `required` and `validations`; "skip" and "cancel" work; option lists show their descriptions, long or multiple-choice questions go out as numbered text ("reply 1, 3"), and `link_button` is sent as a URL button. Files are taken only when asked for, and `accept` gains `"audio"` and `"video"`. `createGuidedServer` accepts the same `whatsapp` config, so a guided flow also runs on WhatsApp.
