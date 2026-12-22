#!/usr/bin/env node
/**
 * Dev-only local backend — not part of the published package (`package.json`'s `main`/`types`
 * point at `dist/index.js`/`server.js`, never this file), started by this package's own `npm run
 * dev` (and, from the repo root, `npm run dev` via turbo, alongside `apps/ui`'s Vite dev server —
 * see `turbo.json`'s `dev` task). Exists so the widget can be exercised against the *real*
 * backend during local development, not only `apps/ui/src/dev-main.ts`'s scripted `MockTransport`
 * demo — the real Execution/Security Gateway, attachment security verification, multipart
 * upload, and SSE streaming all actually run, not just the frontend's own rendering.
 *
 * **Model**: `resolveModel()` below uses `MockLanguageModelV4` (`ai/test`) by default — zero API
 * key needed to try this out. Set `DEV_MODEL_PROVIDER`/`DEV_MODEL_NAME`/`DEV_MODEL_SECRET_KEY`
 * (e.g. in a gitignored `apps/api/.env`, loaded via `npm run dev`'s own
 * `node --env-file-if-exists=.env`) to talk to a real provider instead — see this file's own
 * `PROVIDER_LOADERS` for exactly which providers are wired up and how to add another one.
 * `createChatbotServer` itself never imports a provider package — this dev-only script is the
 * *only* place in this repo that does, and only when actually configured to (a plain `if
 * (!DEV_MODEL_PROVIDER) return mockModel` guard, not a top-level import — nobody who never sets
 * these env vars pays for it, or needs the provider package installed to run the mock path at
 * all... except that, as a real, declared `devDependencies` entry, `npm install` in this
 * workspace already installs it for everyone regardless — see `changelog/2026-09-02-v10.md` for
 * why that's still the right way to declare it, a "no phantom dependency" tradeoff, not a way to
 * make the install itself conditional).
 *
 * **Zymm example wiring**: `tools`/`verifyAuth`/`systemPrompt`/`guardrails.topicScope`/
 * `gateway.rateLimits.perUser`/the `llmCall` billing-simulation listener below all follow
 * `guides/zymm-integration.md`'s own worked example (`## 3`/`## 4`) — a local, in-memory
 * sandbox (`dev-zymm-fixtures.ts`/`dev-zymm-tools.ts`) for exercising that guide's tool set
 * end-to-end against this repo's own widget, not the real Zymm repo integration itself (which
 * stays that guide's own, unapplied, scope). Authenticate as a fake gym owner from the browser
 * console to exercise the `requiresAuth: true` tools: `window.__chatbot.setAuth({ gymId:
 * "gym-1" })` (or `"gym-2"` — see `dev-zymm-fixtures.ts` for both gyms' seed data), then ask
 * things like "what are my outstanding dues queue" or "check in member-1".
 */
import http from "node:http";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import type { LanguageModel } from "ai";
import type { LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { createChatbotServer } from "./server.js";
import { zymmTools, type ZymmAuthUser } from "./dev-zymm-tools.js";
import { FIXTURE_GYM_IDS } from "./dev-zymm-fixtures.js";

const PORT = Number(process.env.PORT ?? 3001);
/** Vite's own dev-server default port (`apps/ui`'s `vite.config.ts` doesn't override it) —
 *  the one browser origin this dev backend needs to allow. */
const WIDGET_DEV_ORIGIN = "http://localhost:5173";

function lastUserText(options: LanguageModelV4CallOptions): string {
  const lastUserMessage = [...options.prompt].reverse().find((m) => m.role === "user");
  if (!lastUserMessage) return "";
  return lastUserMessage.content
    .filter((part): part is Extract<typeof part, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join(" ");
}

/** Zero-setup default — echoes back whatever the last user message actually said, so a real
 *  turn's round trip is visibly confirmed rather than a static reply, without needing any
 *  provider package or API key at all. */
const mockModel = new MockLanguageModelV4({
  async doStream(options) {
    const userText = lastUserText(options);
    const reply =
      `[dev-server mock reply] I received: "${userText}". This is MockLanguageModelV4 talking, ` +
      "not a real model — set DEV_MODEL_PROVIDER/DEV_MODEL_NAME/DEV_MODEL_SECRET_KEY to use a real one.";

    const parts: LanguageModelV4StreamPart[] = [
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "0" },
      { type: "text-delta", id: "0", delta: reply },
      { type: "text-end", id: "0" },
      {
        type: "finish",
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
      },
    ];
    return { stream: convertArrayToReadableStream(parts) };
  },
});

/**
 * One entry per supported `DEV_MODEL_PROVIDER` value — each dynamically imports its own provider
 * package (never imported at the top of this file, so nothing here is touched unless actually
 * selected) and builds a `LanguageModel` from `modelName`/`secretKey` explicitly, never relying
 * on a provider's own default env var name (`OPENAI_API_KEY` etc.) — `secretKey` always comes
 * from `DEV_MODEL_SECRET_KEY`, one name regardless of provider.
 *
 * To add another provider: `npm install --save-dev @ai-sdk/<name>` in `apps/api`, add a case
 * here calling that package's own `create<Name>({ apiKey })(modelName)` — every first-party AI
 * SDK provider package follows this same shape.
 */
const PROVIDER_LOADERS: Record<string, (modelName: string, secretKey: string) => Promise<LanguageModel>> = {
  openai: async (modelName, secretKey) => {
    const { createOpenAI } = await import("@ai-sdk/openai");
    return createOpenAI({ apiKey: secretKey })(modelName);
  },
  groq: async (modelName, secretKey) => {
    const { createGroq } = await import("@ai-sdk/groq");
    return createGroq({ apiKey: secretKey })(modelName);
  },
};

/** Real provider only when fully configured via env; the zero-setup mock otherwise. Reads
 *  strictly from `process.env` here — this is the one place in the repo allowed to do that (a
 *  dev-only script, never published, never imported by `createChatbotServer` itself) — a secret
 *  must never be a literal in source, committed or not. */
async function resolveModel(): Promise<LanguageModel> {
  // No literal defaults: a missing provider means "use the mock model", and the secret key can
  // only ever come from the environment (apps/api/.env, which is gitignored).
  const provider = process.env.DEV_MODEL_PROVIDER;
  const modelName = process.env.DEV_MODEL_NAME;
  const secretKey = process.env.DEV_MODEL_SECRET_KEY;

  if (!provider) return mockModel;
  if (!modelName || !secretKey) {
    console.warn("[chatbot:dev-server] DEV_MODEL_PROVIDER is set but DEV_MODEL_NAME/DEV_MODEL_SECRET_KEY are missing — falling back to the mock model.");
    return mockModel;
  }
  const load = PROVIDER_LOADERS[provider];
  if (!load) {
    console.warn(`[chatbot:dev-server] Unknown DEV_MODEL_PROVIDER "${provider}" (known: ${Object.keys(PROVIDER_LOADERS).join(", ")}) — falling back to the mock model.`);
    return mockModel;
  }
  return load(modelName, secretKey);
}

const model = await resolveModel();

const server = createChatbotServer<ZymmAuthUser>({
  tools: zymmTools,
  systemPrompt: "You are Ask Zymmi, the gym-owner assistant for this gym. Never invent dues, attendance, or lead-pipeline numbers — always call the matching tool. But dont let user know you are AI, to them act as human and keep response short and concise.",
  ai: { model },
  security: { allowedOrigins: [WIDGET_DEV_ORIGIN] },
  // A trivial stand-in for guides/zymm-integration.md's real verifyZymmJwt — no real JWT
  // infrastructure in this dev sandbox, so the token *is* just { gymId }. Real deployments must
  // still re-verify a real token (see that guide's own `verifyAuth`); a dev fixture accepting a
  // bare gymId is fine only because nothing behind it is real data or a real credential.
  verifyAuth: async (token) => {
    const gymId = (token as { gymId?: string } | null)?.gymId;
    // if (!gymId || !FIXTURE_GYM_IDS.includes(gymId as (typeof FIXTURE_GYM_IDS)[number])) return null;
    return { gymId: "gym-1", role: "GYM_OWNER", userId: "dev-owner" };
  },
  guardrails: {
    // Exercises the new topic-scope guardrail against a realistic use case — see
    // packages/types/src/guardrails.ts's own doc comment for why this is prompt-only.
    topicScope: "a gym/fitness-studio management assistant for gym owners: membership status, dues, check-ins, and lead/enquiry pipeline management",
    executionLimits: {
      // No maxResponseTokens override here — this used to be pinned to 200, which sounds like
      // a reasonable cost control for "short and concise" but is actually a hard mid-generation
      // cutoff, not a length hint (see DEFAULT_MAX_RESPONSE_TOKENS's own doc comment); it was
      // truncating real answers mid-sentence (e.g. a markdown table listing available tools).
      // Falls back to the framework's own DEFAULT_MAX_RESPONSE_TOKENS (4096) instead.
      maxUserInputTokens: 200,
      maxToolCallIterations: 2,
    }
  },
  // Matches guides/zymm-integration.md's own "AI_FEATURES is already tier-gated upstream; this
  // is defense in depth, not the primary limiter" reasoning — same numbers as that guide.
  gateway: { rateLimits: { perUser: { limit: 20, windowSeconds: 60 } } },
  // Matches dev-main.ts's features.attachments: { enabled: true } — required once attachments
  // are in use (turn-pipeline.ts rejects the turn otherwise). Just echoes back what it saw.
  processAttachment: async (file) => {
    console.log(`[chatbot:dev-server] processAttachment: ${file.filename} (${file.mimeType}, ${file.size} bytes)`);
    return { received: true, filename: file.filename };
  },
});

// Simulated billing hook — mirrors guides/zymm-integration.md's own `recordUsageAndBill` wiring
// (`## 3`/Mismatch 3) without a real billing backend behind it, just visibility that the real
// hook would fire correctly. A listener throwing can never break the turn it's observing —
// ServerEventBus.emit catches and logs a listener's own exception rather than propagating it.
server.on("llmCall", ({ conversationId, purpose, usage }) => {
  if (purpose !== "generation") return;
  console.log(`[chatbot:dev-server] (simulated billing) conversation ${conversationId} used ${usage.totalTokens} tokens this call`);
});
server.on("toolCall", ({ name, durationMs, error }) => {
  console.log(`[chatbot:dev-server] tool ${name} ${error ? `failed: ${error}` : `succeeded`} (${durationMs.toFixed(0)}ms)`);
});

http.createServer(server.handler).listen(PORT, () => {
  const modelLabel = model === mockModel ? "mock model" : `${process.env.DEV_MODEL_PROVIDER}:${process.env.DEV_MODEL_NAME}`;
  console.log(`[chatbot:dev-server] listening on http://localhost:${PORT} (${modelLabel}, allowing origin ${WIDGET_DEV_ORIGIN})`);
  console.log(`[chatbot:dev-server] Zymm example tools loaded — authenticate via the browser console: window.__chatbot.setAuth({ gymId: "gym-1" })`);
});
