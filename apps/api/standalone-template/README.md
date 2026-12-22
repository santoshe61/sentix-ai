# Standalone hosting template

For a customer with no existing Node/Next server to mount `createChatbotServer()`'s handler
into — the design doc → "## Hosting modes", the Standalone adapter. This directory is a
**template to copy**, not code that runs as part of this monorepo.

## Setup

1. Create a new directory for your deployment (outside this repo).
2. Copy `Dockerfile`, `.dockerignore`, and `chatbot.config.example.js` (renamed to
   `chatbot.config.js`) from here into it. (Installed from npm, this directory is
   `node_modules/sentix-ai/standalone-template/`.)
3. Add a `package.json` there listing `sentix-ai`, plus whichever AI SDK provider package
   (`@ai-sdk/openai`, ...) and any other dependencies your `chatbot.config.js` needs, under
   `"dependencies"`.
4. Fill in `chatbot.config.js` with your real tools, system prompt, and model — see
   `apps/api/src/standalone/load-config.ts` for the exact module contract this file must follow.
5. `docker build -t my-chatbot .` then `docker run -p 3000:3000 --env-file .env my-chatbot`.

See the `Dockerfile`'s own header comment for the full detail, and the main repo `README.md`'s
"Backend" section for `ChatbotServerConfig` itself.
