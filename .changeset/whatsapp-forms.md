---
"sentix-ai": patch
---

New question type: `form` (`{ kind, label, fields, cta?, required? }`), several questions answered in one step. Each field is a `text_input` or `options` block with a `key`; the answers arrive as `message.form` and the server checks every field against its own rules. The widget shows one card with a single Submit; WhatsApp shows it as a native WhatsApp Flow, built and published from `fields` (needs the new optional `whatsapp.businessAccountId`) or sent from a `flowId` you built in Meta's Flow builder. Form answers are kept out of every server event.
