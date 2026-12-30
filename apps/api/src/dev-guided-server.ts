#!/usr/bin/env node
/**
 * Dev-only local backend for guided mode, the LLM-free counterpart of `dev-server.ts`. Not part of
 * the package's public surface. Serves the sample "Acme Shop" flow (`dev-guided-flow.ts`) with no
 * model and no API key.
 *
 * Run it together with the widget's dev page from the repo root:
 *
 *     npm run dev:guided
 *
 * which starts this server on port 3003 and the widget dev page (Vite, http://localhost:5173)
 * pointed at it with `features.startOnOpen` on, so the first menu appears as soon as the chat
 * opens. To try the login-protected branch, run in the browser console:
 *
 *     window.__sentix.setAuth({ userId: "u1" })    // or "u2"; setAuth(null) logs out
 *
 * To try the photo-merge step the browser needs to be a real one (it draws on a canvas).
 */
import http from "node:http";
import { createSentixGuidedServer } from "./guided-server.js";
import { createShopFlow, verifyShopUser, type ShopUser } from "./dev-guided-flow.js";

const PORT = Number(process.env.PORT ?? 3003);
/** Vite's default dev port: the one browser origin this dev backend allows. */
const WIDGET_DEV_ORIGIN = "http://localhost:5173";

const { flow } = createShopFlow();

const server = createSentixGuidedServer<ShopUser>({
  flow,
  verifyAuth: verifyShopUser,
  security: { allowedOrigins: [WIDGET_DEV_ORIGIN] },
});

server.on("guidedStep", ({ conversationId, nodeId, matchedBy }) => {
  console.log(`[sentix:dev-guided-server] ${conversationId.slice(0, 8)} -> ${nodeId} (${matchedBy})`);
});

http.createServer(server.handler).listen(PORT, () => {
  console.log(`[sentix:dev-guided-server] listening on http://localhost:${PORT} (no LLM, allowing origin ${WIDGET_DEV_ORIGIN})`);
  console.log(`[sentix:dev-guided-server] log in from the browser console: window.__sentix.setAuth({ userId: "u1" })`);
});
