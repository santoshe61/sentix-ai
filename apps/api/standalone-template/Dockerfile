# Standalone hosting adapter for sentix-ai — the design doc → "## Hosting modes":
# "customer has no app — we ship a Dockerfile + thin node bootstrap script that installs from
# npm and starts its own HTTP listener."
#
# This file is a template, not something built inside this monorepo. Copy it (and
# .dockerignore, and chatbot.config.example.js as a starting point) into your own deployment
# directory, alongside:
#   - package.json — must list "sentix-ai", "ai" and "zod" (they are optional peer dependencies
#     of sentix-ai, so npm does not install them for you; the standalone server is the LLM
#     server and needs both), plus whichever AI SDK provider package and any dependencies your
#     own tools/chatbot.config.js need, under "dependencies"
#   - chatbot.config.js — your ChatbotServerConfig; see apps/api/src/standalone/load-config.ts
#     in the sentix-ai repository for the exact contract (a plain object, or a function that
#     returns/resolves one)
#
# Then, from that directory:
#   docker build -t my-chatbot .
#   docker run -p 3000:3000 --env-file .env my-chatbot

# node:sqlite (the default Store/StorageAdaptor backing) needs Node >= 22.5 — see
# apps/api/package.json's "engines" field in the sentix-ai repository.
FROM node:22-slim

WORKDIR /app

# Installed as its own layer, before the rest of the build context is copied in, so this layer
# only invalidates when package.json/package-lock.json actually change — editing
# chatbot.config.js alone doesn't force a full npm install on every rebuild.
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

# bootstrap.ts (apps/api/src/standalone/bootstrap.ts) reads CHATBOT_CONFIG_PATH (default
# "./chatbot.config.js") and PORT (default 3000) from the environment — pass them via
# `docker run -e` / --env-file, not build args, so the same image works across environments.
CMD ["node", "node_modules/sentix-ai/dist/standalone/bootstrap.js"]
