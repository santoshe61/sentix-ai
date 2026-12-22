#!/usr/bin/env node
import http from "node:http";
import { createChatbotServer } from "../server.js";
import { loadChatbotConfig } from "./load-config.js";

/**
 * The Standalone hosting adapter's entrypoint (the design doc → "## Hosting modes":
 * "customer has no app — we ship a Dockerfile + thin node bootstrap script that installs from
 * npm and starts its own HTTP listener"). Deliberately thin: load the customer's config, build
 * the server, listen — no framework, no router, no extra dependency, matching `CLAUDE.md`'s
 * "almost no external dependencies" rule and the Mounted adapter's own "raw Node `http`
 * primitives" precedent (`hosting/mounted-adapter.ts`).
 *
 * Invoked either via the shipped `Dockerfile`'s `CMD`, or directly as
 * `node node_modules/sentix-ai/dist/standalone/bootstrap.js` — same entrypoint either way.
 *
 * Environment variables (no CLI flags — this is a container entrypoint, not a general-purpose
 * CLI, so env vars are the natural configuration surface):
 * - `CHATBOT_CONFIG_PATH` — path to the customer's config module, resolved against `cwd`.
 *   Defaults to `./chatbot.config.js`. See `load-config.ts` for the module's shape.
 * - `PORT` — the HTTP port to listen on. Defaults to `3000`.
 */
async function main(): Promise<void> {
  const configPath = process.env.CHATBOT_CONFIG_PATH ?? "./chatbot.config.js";
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`PORT must be a positive integer, got "${process.env.PORT}"`);
  }

  const config = await loadChatbotConfig(configPath);
  const chatbotServer = createChatbotServer(config);

  const httpServer = http.createServer(chatbotServer.handler);

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  // Same `console.*` + `[chatbot]` prefix convention as `config/validate.ts`'s startup
  // triage — there's no logging framework configured yet (Phase 7, "## Not yet designed" in
  // the design doc), and a Standalone container with zero startup output would leave an
  // operator with no way to tell it came up at all.
  console.log(`[chatbot] listening on port ${port} (config: ${configPath})`);

  // Container orchestrators (Docker, Kubernetes, ...) signal shutdown with SIGTERM; Ctrl-C in a
  // local `docker run` sends SIGINT. Close the listener so in-flight requests can finish rather
  // than being cut off mid-response, then exit — matches every other "fail loud, shut down
  // cleanly" preference already established in this codebase (e.g. startup validation's
  // fail-closed defaults).
  const shutdown = (signal: NodeJS.Signals) => {
    console.log(`[chatbot] received ${signal}, shutting down...`);
    httpServer.close(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((caught: unknown) => {
  console.error(`[chatbot] ${caught instanceof Error ? caught.message : String(caught)}`);
  process.exit(1);
});
