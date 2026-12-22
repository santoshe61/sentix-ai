---
"sentix-ai": patch
---

Bug fixes. The widget now sends its guided start turn and shows its greeting when a floating window starts open, and a greeting you set in `i18n.strings.greeting` is no longer dropped with `startOnOpen`. WhatsApp button and list taps and media captions now reach the bot. The model remembers the questions and files the bot showed (stored or signed as a short note). The package ships its own `dist/chatbot.min.js` (pin that file and its `.sri` for SRI), so jsDelivr no longer minifies it. `ai` and `zod` are now optional peer dependencies: a guided-only install no longer pulls them in, and an LLM server installs them itself (`npm install sentix-ai ai zod`).
