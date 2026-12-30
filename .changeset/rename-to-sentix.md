---
"sentix-ai": minor
---

Everything now says Sentix; only the top-level name is `SentixAI`. Renamed `window.Chatbot` to `window.SentixAI`, `createChatbotServer` to `createSentixServer`, `createGuidedServer` to `createSentixGuidedServer`, `defineTool` to `defineSentixTool`, the types `ChatbotWidget`, `ChatbotConfigOptions`, `ChatbotServerConfig`, `ChatbotServer` to `SentixWidget`, `SentixConfigOptions`, `SentixServerConfig`, `SentixServer`, the widget file to `dist/sentix.min.js`, the command to `sentix-standalone`, `CHATBOT_CONFIG_PATH` to `SENTIX_CONFIG_PATH` (default `./sentix.config.js`), and the data folder to `.sentix/`. The old names are removed with no aliases; see CHANGELOG.md. New README "API reference" section.
