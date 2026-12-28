import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { LlmCallEventPayload, PromptExchangeEventPayload, Store, StorageAdaptor, ToolCallEventPayload, ToolDefinition, TurnDoneEventPayload } from "@sentix-ai/types";
import type { LanguageModel } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";
import { loadHistory, runTurnPipeline, type TurnPipelineDeps } from "./turn-pipeline.js";
import { signMessage } from "../transcript/sign.js";
import { ServerEventBus } from "../server-event-bus.js";
import { DefaultExecutionGateway } from "../gateway/execution-gateway.js";

const OFF_MODERATION = { violence: "off", hate: "off", self_harm: "off", sexual: "off", harassment: "off" } as const;

/** A one-step, text-only `doStream` response — real, non-zero token usage so
 *  `llmCall`-event tests have something meaningful to assert on. */
function mockGenerationModel(text: string): LanguageModel {
  return new MockLanguageModelV4({
    doStream: {
      stream: convertArrayToReadableStream([
        { type: "stream-start", warnings: [] },
        { type: "text-start", id: "1" },
        { type: "text-delta", id: "1", delta: text },
        { type: "text-end", id: "1" },
        {
          type: "finish",
          finishReason: { unified: "stop", raw: undefined },
          usage: {
            inputTokens: { total: 42, noCache: 42, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 7, text: 7, reasoning: undefined },
          },
        },
      ]),
    },
  });
}

const SECRET = "test-signing-secret";

class MemoryStore implements Store {
  private readonly map = new Map<string, unknown>();
  async get(key: string) {
    return this.map.get(key);
  }
  async set(key: string, value: unknown) {
    this.map.set(key, value);
  }
  async incr(key: string) {
    const next = ((this.map.get(key) as number) ?? 0) + 1;
    this.map.set(key, next);
    return next;
  }
  async delete(key: string) {
    this.map.delete(key);
  }
}

/** Only `storageAdaptor` and `signingSecret` matter to `loadHistory` — the rest of
 *  `TurnPipelineDeps` is irrelevant to this function and never read by it. `events` defaults to
 *  a real `ServerEventBus` (never `undefined`, matching every real construction via
 *  `server.ts`) since `runTurnPipeline` now emits `llmCall`/`toolCall` from several points
 *  earlier in the pipeline than the old `turnDone`-only emit at the very end — a test exercising
 *  any of those paths needs a working bus to call `.emit` on, not just tests that reach the end
 *  of a successful turn. */
function fakeDeps(overrides: Partial<TurnPipelineDeps<unknown>> = {}): TurnPipelineDeps<unknown> {
  // gatewayConfig/guardrails default to {} — matching what a real server.ts construction always
  // passes (`config.gateway ?? {}`, `config.guardrails ?? {}`), since runTurnPipeline now reads
  // both unconditionally near the top of every turn (the turn-budget timer, the input-token
  // check), not just deep inside paths a given test opts into.
  return { signingSecret: SECRET, events: new ServerEventBus(), gatewayConfig: {}, guardrails: {}, ...overrides } as TurnPipelineDeps<unknown>;
}

function fakeRequest(overrides: Partial<ChatTurnRequest> = {}): ChatTurnRequest {
  return {
    conversationId: "conv-1",
    turnId: "turn-2",
    message: { content: "current turn's message", source: "user" },
    ...overrides,
  };
}

/**
 * `loadHistory` is the one place a client-held-mode `transcriptSoFar` gets trusted or rejected —
 * covers the happy path (a genuinely-signed entry for this conversation), signature tampering,
 * and the cross-conversation replay case this test file exists specifically to pin down (see the
 * doc comment on `loadHistory` itself for why `verifyMessage` alone isn't enough).
 */
describe("loadHistory", () => {
  it("server-held mode: loads from storageAdaptor and ignores transcriptSoFar entirely", async () => {
    const storageAdaptor: StorageAdaptor = {
      async saveMessage() {},
      async loadConversation() {
        return {
          conversation: { conversationId: "conv-1", createdAt: "t", updatedAt: "t" },
          messages: [{ role: "user", content: "from storage", turnId: "turn-1", sequence: 0 }],
        };
      },
      async saveFeedback() {},
      async deleteConversation() {},
    };
    const request = fakeRequest({ transcriptSoFar: [{ role: "user", content: "ignored", turnId: "turn-1", sequence: 0 }] });
    const history = await loadHistory(fakeDeps({ storageAdaptor }), request);
    assert.deepEqual(history, [{ role: "user", content: "from storage" }]);
  });

  it("client-held mode: accepts a user entry unconditionally (no signature required)", async () => {
    const request = fakeRequest({ transcriptSoFar: [{ role: "user", content: "hi", turnId: "turn-1", sequence: 0 }] });
    const history = await loadHistory(fakeDeps(), request);
    assert.deepEqual(history, [{ role: "user", content: "hi" }]);
  });

  it("client-held mode: accepts a validly-signed assistant entry for the same conversation", async () => {
    const signed = signMessage({ role: "assistant", content: "hello there", conversationId: "conv-1", turnId: "turn-1", sequence: 0 }, SECRET);
    const request = fakeRequest({ transcriptSoFar: [signed] });
    const history = await loadHistory(fakeDeps(), request);
    assert.deepEqual(history, [{ role: "assistant", content: "hello there" }]);
  });

  it("client-held mode: drops an entry with a tampered signature", async () => {
    const signed = signMessage({ role: "assistant", content: "hello there", conversationId: "conv-1", turnId: "turn-1", sequence: 0 }, SECRET);
    const tampered = { ...signed, content: "attacker-controlled content" };
    const request = fakeRequest({ transcriptSoFar: [tampered] });
    const history = await loadHistory(fakeDeps(), request);
    assert.deepEqual(history, []);
  });

  it("client-held mode: drops a validly-signed entry replayed from a different conversation", async () => {
    // Signed for "conv-other" — a real, validly-issued SignedMessage, just not for this
    // conversation. Its own signature checks out fine in isolation; only the conversationId
    // cross-check this test targets catches the replay.
    const signedForAnotherConversation = signMessage(
      { role: "assistant", content: "secret from a different conversation", conversationId: "conv-other", turnId: "turn-9", sequence: 0 },
      SECRET,
    );
    const request = fakeRequest({ conversationId: "conv-1", transcriptSoFar: [signedForAnotherConversation] });
    const history = await loadHistory(fakeDeps(), request);
    assert.deepEqual(history, []);
  });

  it("client-held mode: preserves array order, mixing user and verified assistant entries", async () => {
    const signed = signMessage({ role: "assistant", content: "reply", conversationId: "conv-1", turnId: "turn-1", sequence: 1 }, SECRET);
    const request = fakeRequest({
      transcriptSoFar: [
        { role: "user", content: "question", turnId: "turn-1", sequence: 0 },
        signed,
      ],
    });
    const history = await loadHistory(fakeDeps(), request);
    assert.deepEqual(history, [
      { role: "user", content: "question" },
      { role: "assistant", content: "reply" },
    ]);
  });
});

/**
 * A `runTurnPipeline` path testable without mocking the AI SDK's `LanguageModel` at all — the
 * attachments-without-a-handler guard throws before `deps.model` is ever touched (see
 * `runTurnPipeline`'s own doc comment), so this exercises the real function end-to-end rather
 * than a unit in isolation.
 */
describe("runTurnPipeline — attachments without a processAttachment handler", () => {
  it("fails the turn with a validation error instead of silently dropping the attachments", async () => {
    const deps = fakeDeps({ store: new MemoryStore(), processAttachment: undefined });
    const request = fakeRequest({ attachments: [{ id: "a1", filename: "f.png", mimeType: "image/png", size: 10 }] });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(messages.length, 2);
    assert.equal(messages[0].event.type, "error");
    assert.equal(messages[0].event.type === "error" ? messages[0].event.error.code : undefined, "attachments_without_handler");
    assert.equal(messages[1].event.type, "done");
  });
});

/**
 * Covers the actual wiring between `runTurnPipeline` and `guardrails/moderation.ts` — not
 * `moderateContent`'s own classification logic (`moderation.test.ts` already covers that with a
 * fake `classify`, no AI SDK mocking needed). A flagged input throws before `runTurn`'s own
 * `streamText` call is ever reached, so `MockLanguageModelV4`'s `doStream` never needs to be
 * configured here — only `doGenerate`, which is all `moderateWithModel`'s `generateText` call
 * exercises.
 */
describe("runTurnPipeline — input moderation", () => {
  function mockClassifierModel(responseText: string): LanguageModel {
    return new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: responseText }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
        warnings: [],
      },
    });
  }

  it("rejects the turn with a moderation error before the Agent Runtime ever runs, when the classifier flags the input", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: {},
      gatewayConfig: {},
      model: mockClassifierModel('{"triggeredCategories":["violence"]}'),
    });
    const request = fakeRequest({ message: { content: "something violent", source: "user" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(messages.length, 2);
    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") {
      assert.equal(messages[0].event.error.category, "moderation");
      assert.equal(messages[0].event.error.code, "input_moderation_blocked");
      assert.equal(messages[0].event.error.retryable, false);
    }
    assert.equal(messages[1].event.type, "done");
  });

  it("does not moderate a programmatic (host-initiated) message, even against a classifier configured to flag everything", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: {},
      gatewayConfig: {},
      systemPrompt: "test",
      // Would flag literally anything if the moderation check ran at all — the assertion below
      // only holds if the "user"-only guard actually skipped calling it for this source.
      model: mockClassifierModel('{"triggeredCategories":["violence"]}'),
    });
    const request = fakeRequest({ message: { content: "host-injected content", source: "programmatic" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(
      messages.some((m) => m.event.type === "error" && m.event.error.code === "input_moderation_blocked"),
      false,
    );
  });
});

/**
 * Covers `guardrails/attachment-security.ts`'s wiring into `runTurnPipeline` — not
 * `verifyAttachments`'s own logic (`attachment-security.test.ts` already covers that with plain
 * fakes, no AI SDK involved). A rejected attachment throws before `deps.model` is ever touched
 * (same reasoning the "attachments without a processAttachment handler" describe block above
 * gives), so these tests need no model mock at all.
 */
describe("runTurnPipeline — attachment security", () => {
  const validPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);

  it("rejects the turn when an attachment's declared size doesn't match its actual bytes", async () => {
    const deps = fakeDeps({ store: new MemoryStore(), processAttachment: async () => ({}), guardrails: {}, gatewayConfig: {} });
    const request = fakeRequest({ attachments: [{ id: "a1", filename: "f.png", mimeType: "image/png", size: 999 }] });
    const attachmentFiles = new Map([["a1", { filename: "f.png", mimeType: "image/png", size: validPng.length, data: validPng }]]);
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal, attachmentFiles);

    assert.equal(messages.length, 2);
    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") {
      assert.equal(messages[0].event.error.category, "attachment");
      assert.equal(messages[0].event.error.retryable, false);
    }
    assert.equal(messages[1].event.type, "done");
  });

  it("rejects the turn when a configured scanAttachment flags a file, with the scanner's own reason", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      processAttachment: async () => ({}),
      guardrails: { attachmentSecurity: { scanAttachment: async () => ({ clean: false, reason: "Matched a known bad signature" }) } },
      gatewayConfig: {},
    });
    const request = fakeRequest({ attachments: [{ id: "a1", filename: "f.png", mimeType: "image/png", size: validPng.length }] });
    const attachmentFiles = new Map([["a1", { filename: "f.png", mimeType: "image/png", size: validPng.length, data: validPng }]]);
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal, attachmentFiles);

    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") {
      assert.equal(messages[0].event.error.category, "attachment");
      assert.equal(messages[0].event.error.message, "Matched a known bad signature");
    }
  });

  it("does not reject a well-formed attachment, and reaches past the attachment-security gate for one carrying an original", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      processAttachment: async () => ({}),
      guardrails: {},
      gatewayConfig: {},
    });
    const request = fakeRequest({
      attachments: [
        { id: "a1", filename: "f.png", mimeType: "image/png", size: validPng.length, original: { size: 5_000_000, width: 4032, height: 3024, format: "image/jpeg" } },
      ],
    });
    const attachmentFiles = new Map([["a1", { filename: "f.png", mimeType: "image/png", size: validPng.length, data: validPng }]]);
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal, attachmentFiles);

    // Not asserting the turn's final outcome (deps.model isn't a usable LanguageModel here) —
    // only that neither the attachment-security gate nor the tool-registration/system-prompt
    // code building the conditional requestOriginalAttachment tool threw before reaching it.
    assert.equal(
      messages.some((m) => m.event.type === "error" && (m.event.error.category === "attachment" || m.event.error.category === "validation")),
      false,
    );
  });
});

/**
 * Covers the function-form `systemPrompt`/`model` resolution (per-tenant prompt and model),
 * both resolved once, right after `verifyAuth`, so they can react
 * to the turn's verified `authUser` (see `TurnResolutionContext`'s own doc comment for why).
 */
describe("runTurnPipeline — function-form systemPrompt and ai.model", () => {
  it("resolves both once per turn, passing the same verified authUser to each", async () => {
    const capturedContexts: unknown[] = [];
    const authUser = { tenantId: "tenant-42", role: "OWNER" };
    const model = mockGenerationModel("hello");

    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      verifyAuth: async () => authUser,
      systemPrompt: (context) => {
        capturedContexts.push({ via: "systemPrompt", ...context });
        return `You are the assistant for ${(context.authUser as typeof authUser).tenantId}`;
      },
      model: (context) => {
        capturedContexts.push({ via: "model", ...context });
        return model;
      },
    });
    const request = fakeRequest({ message: { content: "hi", source: "user" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(capturedContexts.length, 2);
    for (const captured of capturedContexts) {
      assert.deepEqual((captured as { authUser: unknown }).authUser, authUser);
      assert.equal((captured as { conversationId: string }).conversationId, "conv-1");
    }
    // Both resolvers ran and the turn actually completed using the resolved model — a text event
    // reached the client, not just an early error.
    assert.equal(messages.some((m) => m.event.type === "text" && m.event.content === "hello"), true);
  });

  it("still works with the plain string/static forms — the common case stays unchanged", async () => {
    const model = mockGenerationModel("hi there");
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      systemPrompt: "You are a plain static assistant.",
      model,
    });
    const request = fakeRequest({ message: { content: "hi", source: "user" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(messages.some((m) => m.event.type === "text" && m.event.content === "hi there"), true);
  });
});

/**
 * Covers the `llmCall` server event — the authorable usage-tracking hook
 * per-tenant usage billing needs. Real token counts, not estimates: both
 * tests assert the exact numbers the mock model's `finish`/`doGenerate` usage chunks report.
 */
describe("runTurnPipeline — llmCall server event", () => {
  it("fires once with purpose 'generation' and the main call's real usage", async () => {
    const events = new ServerEventBus();
    const calls: LlmCallEventPayload[] = [];
    events.on("llmCall", (payload) => calls.push(payload));

    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      model: mockGenerationModel("hello"),
      events,
    });
    const request = fakeRequest();
    await runTurnPipeline(deps, request, () => {}, new AbortController().signal);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].purpose, "generation");
    assert.deepEqual(calls[0].usage, { inputTokens: 42, outputTokens: 7, totalTokens: 49 });
    assert.equal(calls[0].conversationId, "conv-1");
  });

  it("fires with purpose 'moderation' for the classifier's own call, in addition to 'generation'", async () => {
    const events = new ServerEventBus();
    const calls: LlmCallEventPayload[] = [];
    events.on("llmCall", (payload) => calls.push(payload));

    // One model instance serves both the moderation classifier (doGenerate) and the main
    // generation call (doStream) — exactly how deps.model is actually used in production.
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: '{"triggeredCategories":[]}' }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 15, noCache: 15, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 3, text: 3, reasoning: undefined },
        },
        warnings: [],
      },
      doStream: {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "1" },
          { type: "text-delta", id: "1", delta: "all clear" },
          { type: "text-end", id: "1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: {
              inputTokens: { total: 42, noCache: 42, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 7, text: 7, reasoning: undefined },
            },
          },
        ]),
      },
    });

    const deps = fakeDeps({ store: new MemoryStore(), tools: [], guardrails: {}, gatewayConfig: {}, model, events });
    const request = fakeRequest({ message: { content: "a perfectly normal message", source: "user" } });
    await runTurnPipeline(deps, request, () => {}, new AbortController().signal);

    // One "generation" call plus one "moderation" call per classification — the input check and
    // one per assistant text segment (here, one segment: "all clear") both go through the same
    // classifier, per moderation.ts's own doc comment ("once for the user's input, once per
    // assistant text segment on the way out").
    const purposes = calls.map((c) => c.purpose).sort();
    assert.deepEqual(purposes, ["generation", "moderation", "moderation"]);
    const moderationCalls = calls.filter((c) => c.purpose === "moderation");
    for (const call of moderationCalls) {
      assert.deepEqual(call.usage, { inputTokens: 15, outputTokens: 3, totalTokens: 18 });
    }
  });

  it("a throwing llmCall listener never defeats moderation or breaks the turn", async () => {
    const events = new ServerEventBus();
    events.on("llmCall", () => {
      throw new Error("customer's own listener blew up");
    });

    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: '{"triggeredCategories":["violence"]}' }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: undefined, text: undefined, reasoning: undefined },
        },
        warnings: [],
      },
    });

    const deps = fakeDeps({ store: new MemoryStore(), tools: [], guardrails: {}, gatewayConfig: {}, model, events });
    const request = fakeRequest({ message: { content: "something violent", source: "user" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    // Moderation still worked — the listener's own exception didn't get mistaken for the
    // classifier call itself failing (see server-event-bus.ts's own doc comment on why emit()
    // guards each listener).
    assert.equal(messages.length, 2);
    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") assert.equal(messages[0].event.error.code, "input_moderation_blocked");
  });
});

/** Covers the `toolCall` server event — real per-tool duration/error visibility, success and
 *  failure, without a customer having to build their own tracing around every tool. */
describe("runTurnPipeline — toolCall server event", () => {
  const echoToolInputSchema = z.object({ value: z.string() });

  function mockToolCallModel(toolCallId: string): LanguageModel {
    return new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "tool-call", toolCallId, toolName: "echoTool", input: JSON.stringify({ value: "hi" }) },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: undefined },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 2, text: 2, reasoning: undefined },
              },
            },
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "2" },
            { type: "text-delta", id: "2", delta: "done" },
            { type: "text-end", id: "2" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: { total: 20, noCache: 20, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 4, text: 4, reasoning: undefined },
              },
            },
          ]),
        },
      ],
    });
  }

  it("fires with real duration on a successful tool call", async () => {
    const events = new ServerEventBus();
    const calls: ToolCallEventPayload[] = [];
    events.on("toolCall", (payload) => calls.push(payload));

    const echoTool: ToolDefinition<typeof echoToolInputSchema> = {
      name: "echoTool",
      description: "Echoes its input back.",
      inputSchema: echoToolInputSchema,
      async execute(input) {
        return { echoed: input.value };
      },
    };

    const store = new MemoryStore();
    const deps = fakeDeps({
      store,
      tools: [echoTool],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      gateway: new DefaultExecutionGateway({}, store, events),
      model: mockToolCallModel("call-1"),
      events,
    });
    const request = fakeRequest();
    await runTurnPipeline(deps, request, () => {}, new AbortController().signal);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, "echoTool");
    assert.equal(calls[0].toolCallId, "call-1");
    assert.equal(calls[0].error, undefined);
    assert.equal(typeof calls[0].durationMs, "number");
  });

  it("fires with the error message on a failing tool call, and still lets the turn finish", async () => {
    const events = new ServerEventBus();
    const calls: ToolCallEventPayload[] = [];
    events.on("toolCall", (payload) => calls.push(payload));

    const echoTool: ToolDefinition<typeof echoToolInputSchema> = {
      name: "echoTool",
      description: "Echoes its input back.",
      inputSchema: echoToolInputSchema,
      async execute() {
        throw new Error("downstream API is down");
      },
    };

    const store = new MemoryStore();
    const deps = fakeDeps({
      store,
      tools: [echoTool],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      gateway: new DefaultExecutionGateway({}, store, events),
      model: mockToolCallModel("call-2"),
      events,
    });
    const request = fakeRequest();
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].error, "downstream API is down");
    // The turn as a whole still completes — a tool failure surfaces as a normal tool_result
    // error the model can narrate, not a hard stop (the design doc's own Auth section).
    assert.equal(messages.some((m) => m.event.type === "done"), true);
  });
});

/**
 * Covers `run-turn.ts`'s `redactToolNames` backstop — the anti-disclosure system-prompt
 * instruction (`system-prompt.ts`) is advisory only, so this exercises the deterministic,
 * code-level guarantee that actually stops a tool's internal identifier from reaching the
 * client even when the mocked model "ignores" that instruction and says the name outright.
 */
describe("runTurnPipeline — tool-name redaction in assistant text", () => {
  it("strips an available tool's exact name out of the assistant's own reply before it reaches the client", async () => {
    const secretTool: ToolDefinition<z.ZodObject<{ userId: z.ZodString }>> = {
      name: "getDuesStatus",
      description: "Looks up a member's dues status.",
      inputSchema: z.object({ userId: z.string() }),
      async execute() {
        return { ok: true };
      },
    };

    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [secretTool],
      guardrails: {},
      gatewayConfig: {},
      model: mockGenerationModel("Sure — I can call getDuesStatus to check that for you."),
    });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, fakeRequest(), (m) => messages.push(m), new AbortController().signal);

    const textEvent = messages.find((m) => m.event.type === "text");
    const content = textEvent?.event.type === "text" ? textEvent.event.content : undefined;
    assert.ok(content, "expected a text event");
    assert.ok(!content!.includes("getDuesStatus"), `tool name leaked into client-visible text: ${content}`);
    assert.ok(content!.includes("an internal tool"));
  });

  it("does not touch ordinary prose that merely contains a tool's name as a substring of a longer word", async () => {
    // A tool literally named "status" shouldn't cause "statuses" in an unrelated sentence to be
    // mangled — the redaction is word-bounded, not a naive substring replace.
    const tool: ToolDefinition<z.ZodObject<Record<string, never>>> = {
      name: "status",
      description: "d",
      inputSchema: z.object({}),
      async execute() {
        return {};
      },
    };
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [tool],
      guardrails: {},
      gatewayConfig: {},
      model: mockGenerationModel("Here are the statuses you asked about."),
    });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, fakeRequest(), (m) => messages.push(m), new AbortController().signal);

    const textEvent = messages.find((m) => m.event.type === "text");
    const content = textEvent?.event.type === "text" ? textEvent.event.content : undefined;
    assert.equal(content, "Here are the statuses you asked about.");
  });
});

/** Covers `gateway.rateLimits.perUser` — enforced only once `verifyAuth` has actually resolved
 *  an `authUser`, independently of `perSession`. */
describe("runTurnPipeline — perUser rate limiting", () => {
  it("rejects the second turn from the same authenticated caller within the window, even across different conversations", async () => {
    const store = new MemoryStore();
    const deps = fakeDeps({
      store,
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: { rateLimits: { perUser: { limit: 1, windowSeconds: 60 } } },
      verifyAuth: async () => ({ userId: "u1" }),
      model: mockGenerationModel("ok"),
    });

    const first = await collectMessages(deps, fakeRequest({ conversationId: "conv-a", token: "same-token" }));
    assert.equal(first.some((m) => m.event.type === "error"), false);

    const second = await collectMessages(deps, fakeRequest({ conversationId: "conv-b", token: "same-token" }));
    assert.equal(second[0].event.type, "error");
    if (second[0].event.type === "error") assert.equal(second[0].event.error.code, "user_rate_limit_exceeded");
  });

  it("does not enforce perUser when verifyAuth isn't configured (no authUser to key on)", async () => {
    const store = new MemoryStore();
    // A fresh model instance per call — a MockLanguageModelV4's `doStream` wraps one
    // already-consumed ReadableStream once read, so reusing a single instance across two
    // real (non-rate-limited) turns would make the second call's own stream consumption fail
    // for a reason unrelated to what this test actually checks.
    const baseDeps = { store, tools: [], guardrails: { moderation: { categories: OFF_MODERATION } }, gatewayConfig: { rateLimits: { perUser: { limit: 1, windowSeconds: 60 } } } };

    const first = await collectMessages(fakeDeps({ ...baseDeps, model: mockGenerationModel("ok") }), fakeRequest({ conversationId: "conv-a", token: "same-token" }));
    const second = await collectMessages(fakeDeps({ ...baseDeps, model: mockGenerationModel("ok") }), fakeRequest({ conversationId: "conv-b", token: "same-token" }));
    assert.equal(first.some((m) => m.event.type === "error"), false);
    assert.equal(second.some((m) => m.event.type === "error"), false);
  });

  async function collectMessages(deps: TurnPipelineDeps<unknown>, request: ChatTurnRequest): Promise<ChatStreamMessage[]> {
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);
    return messages;
  }
});

/** Covers the `turnDone` server event's structured-summary fields — `durationMs`, `outcome`,
 *  aggregated `usage`, `llmCallCount`, `toolCallCount` — added on top of the identifiers it
 *  always carried. Real per-event coverage for `llmCall`/`toolCall` already lives in their own
 *  `describe` blocks above; this one is specifically about correct aggregation across a turn. */
describe("runTurnPipeline — turnDone server event", () => {
  it("fires with outcome 'success' and the generation call's usage for a plain turn", async () => {
    const events = new ServerEventBus();
    const summaries: TurnDoneEventPayload[] = [];
    events.on("turnDone", (payload) => summaries.push(payload));

    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      model: mockGenerationModel("hello"),
      events,
    });
    await runTurnPipeline(deps, fakeRequest(), () => {}, new AbortController().signal);

    assert.equal(summaries.length, 1);
    const summary = summaries[0];
    assert.equal(summary.outcome, "success");
    assert.equal(summary.error, undefined);
    assert.equal(summary.llmCallCount, 1);
    assert.equal(summary.toolCallCount, 0);
    assert.deepEqual(summary.usage, { inputTokens: 42, outputTokens: 7, totalTokens: 49 });
    assert.equal(typeof summary.durationMs, "number");
    assert.equal(summary.durationMs >= 0, true);
    assert.equal(summary.conversationId, "conv-1");
    assert.equal(summary.turnId, "turn-2");
  });

  it("fires with outcome 'error' and the same category/code a client-side error event carries, when a turn is rejected", async () => {
    const events = new ServerEventBus();
    const summaries: TurnDoneEventPayload[] = [];
    events.on("turnDone", (payload) => summaries.push(payload));

    // Flags the user's own input — rejects before the Agent Runtime ever runs, so this turn's
    // only llmCall is the one moderation classification.
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: '{"triggeredCategories":["violence"]}' }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 15, noCache: 15, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 3, text: 3, reasoning: undefined },
        },
        warnings: [],
      },
    });

    const deps = fakeDeps({ store: new MemoryStore(), tools: [], guardrails: {}, gatewayConfig: {}, model, events });
    await runTurnPipeline(deps, fakeRequest({ message: { content: "something violent", source: "user" } }), () => {}, new AbortController().signal);

    assert.equal(summaries.length, 1);
    const summary = summaries[0];
    assert.equal(summary.outcome, "error");
    assert.deepEqual(summary.error, { category: "moderation", code: "input_moderation_blocked", message: summary.error?.message });
    assert.equal(summary.llmCallCount, 1);
    assert.deepEqual(summary.usage, { inputTokens: 15, outputTokens: 3, totalTokens: 18 });
  });

  it("counts a tool call toward toolCallCount alongside the generation calls that surround it", async () => {
    const events = new ServerEventBus();
    const summaries: TurnDoneEventPayload[] = [];
    events.on("turnDone", (payload) => summaries.push(payload));

    const echoToolInputSchema = z.object({ value: z.string() });
    const echoTool: ToolDefinition<typeof echoToolInputSchema> = {
      name: "echoTool",
      description: "Echoes its input back.",
      inputSchema: echoToolInputSchema,
      async execute(input) {
        return { echoed: input.value };
      },
    };
    const model = new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "tool-call", toolCallId: "call-1", toolName: "echoTool", input: JSON.stringify({ value: "hi" }) },
            {
              type: "finish",
              finishReason: { unified: "tool-calls", raw: undefined },
              usage: {
                inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 2, text: 2, reasoning: undefined },
              },
            },
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "2" },
            { type: "text-delta", id: "2", delta: "done" },
            { type: "text-end", id: "2" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: {
                inputTokens: { total: 20, noCache: 20, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 4, text: 4, reasoning: undefined },
              },
            },
          ]),
        },
      ],
    });

    const store = new MemoryStore();
    const deps = fakeDeps({
      store,
      tools: [echoTool],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: {},
      gateway: new DefaultExecutionGateway({}, store, events),
      model,
      events,
    });
    await runTurnPipeline(deps, fakeRequest(), () => {}, new AbortController().signal);

    assert.equal(summaries.length, 1);
    const summary = summaries[0];
    assert.equal(summary.outcome, "success");
    assert.equal(summary.toolCallCount, 1);
    // streamText sums usage across every step of a multi-step tool-calling turn into one
    // `result.usage` — run-turn.ts's own onUsage fires once per turn, not once per step, so this
    // turn's one llmCall already carries the combined total (10+20 in, 2+4 out), not two events.
    assert.equal(summary.llmCallCount, 1);
    assert.deepEqual(summary.usage, { inputTokens: 30, outputTokens: 6, totalTokens: 36 });
  });
});

/**
 * `GuardrailsConfig.executionLimits.maxUserInputTokens` — rejects a pathologically long
 * user-authored message before the model is ever touched (cheapest possible gate, first thing
 * inside `runTurnPipeline`'s own try block). No `doStream`/`doGenerate` needs configuring on the
 * model here for the rejection case since the gate throws before either would be reached.
 */
describe("runTurnPipeline — user input token limit", () => {
  it("rejects a message that estimates over the default limit before the model is ever called", async () => {
    const deps = fakeDeps({ store: new MemoryStore(), tools: [] });
    // estimateTokens is Math.ceil(length / 4); DEFAULT_MAX_USER_INPUT_TOKENS is 2000, so 9000
    // chars (~2250 estimated tokens) is comfortably over without needing to know the exact
    // constant here.
    const request = fakeRequest({ message: { content: "a".repeat(9000), source: "user" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") {
      assert.equal(messages[0].event.error.category, "validation");
      assert.equal(messages[0].event.error.code, "input_too_long");
      assert.equal(messages[0].event.error.retryable, false);
    }
    assert.equal(messages[messages.length - 1].event.type, "done");
  });

  it("rejects a message over a customer-configured limit, even if under the default", async () => {
    const deps = fakeDeps({ store: new MemoryStore(), tools: [], guardrails: { executionLimits: { maxUserInputTokens: 5 } } });
    const request = fakeRequest({ message: { content: "well over twenty characters long", source: "user" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") assert.equal(messages[0].event.error.code, "input_too_long");
  });

  it("does not reject a programmatic message regardless of length — end-user limits don't apply to it", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { executionLimits: { maxUserInputTokens: 1 }, moderation: { categories: OFF_MODERATION } },
      model: mockGenerationModel("ok"),
    });
    const request = fakeRequest({ message: { content: "a".repeat(1000), source: "programmatic" } });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);

    assert.equal(
      messages.some((m) => m.event.type === "error" && m.event.error.code === "input_too_long"),
      false,
    );
  });
});

/**
 * `GatewayConfig.timeouts.turnBudgetMs` — bounds the *whole* turn's wall-clock time, distinct
 * from `timeouts.toolMs` (a single tool call). `hangingModel` below simulates a model that never
 * finishes streaming, so the only thing that can end the turn is the budget timer's own abort.
 */
describe("runTurnPipeline — turn wall-clock budget", () => {
  function hangingModel(): LanguageModel {
    return new MockLanguageModelV4({
      // A function (not a static object) so it receives this call's real `abortSignal` — mirrors
      // how a real provider ties its own HTTP stream to the AI SDK's abort signal. The stream
      // never emits a finish part on its own; it only ever ends via that signal firing.
      doStream: async (options) => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            options.abortSignal?.addEventListener("abort", () => {
              controller.error(new DOMException("Aborted", "AbortError"));
            });
          },
        }),
      }),
    });
  }

  it("aborts and reports a timeout ChatError once turnBudgetMs elapses", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gatewayConfig: { timeouts: { turnBudgetMs: 20 } },
      model: hangingModel(),
    });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, fakeRequest(), (m) => messages.push(m), new AbortController().signal);

    assert.equal(messages[0].event.type, "error");
    if (messages[0].event.type === "error") {
      assert.equal(messages[0].event.error.category, "timeout");
      assert.equal(messages[0].event.error.code, "turn_budget_exceeded");
      assert.equal(messages[0].event.error.retryable, true);
    }
    assert.equal(messages[messages.length - 1].event.type, "done");
  });
});

/**
 * The opt-in debug-logging channel (`server.on("promptExchange", ...)`), distinct from
 * `llmCall` — covers both purposes the doc comment promises: the main generation call and a
 * moderation classifier call.
 */
describe("runTurnPipeline — promptExchange server event", () => {
  it("fires with purpose 'generation' carrying the real system prompt, messages, and response text", async () => {
    const events = new ServerEventBus();
    const exchanges: PromptExchangeEventPayload[] = [];
    events.on("promptExchange", (payload) => exchanges.push(payload));

    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "Base.",
      model: mockGenerationModel("hello there"),
      events,
    });
    const request = fakeRequest({ message: { content: "hi", source: "user" } });
    await runTurnPipeline(deps, request, () => {}, new AbortController().signal);

    const generationExchange = exchanges.find((e) => e.purpose === "generation");
    assert.ok(generationExchange);
    assert.match(generationExchange!.systemPrompt ?? "", /Base\./);
    assert.equal(generationExchange!.responseText, "hello there");
    assert.ok(generationExchange!.messages.some((m) => m.role === "user" && m.content === "hi"));
  });

  it("fires with purpose 'moderation' for the classifier's own call", async () => {
    const events = new ServerEventBus();
    const exchanges: PromptExchangeEventPayload[] = [];
    events.on("promptExchange", (payload) => exchanges.push(payload));

    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: '{"triggeredCategories":[]}' }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      },
      doStream: {
        stream: convertArrayToReadableStream([
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "1" },
          { type: "text-delta", id: "1", delta: "fine" },
          { type: "text-end", id: "1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        ]),
      },
    });

    const deps = fakeDeps({ store: new MemoryStore(), tools: [], model, events });
    const request = fakeRequest({ message: { content: "a perfectly normal message", source: "user" } });
    await runTurnPipeline(deps, request, () => {}, new AbortController().signal);

    const moderationExchange = exchanges.find((e) => e.purpose === "moderation");
    assert.ok(moderationExchange);
    assert.equal(moderationExchange!.systemPrompt, undefined);
    assert.equal(moderationExchange!.responseText, '{"triggeredCategories":[]}');
    assert.equal(moderationExchange!.messages.length, 1);
  });
});

/**
 * B1: the message sequence counter lives in the `Store`, which can be empty after a restart,
 * while the stored conversation still holds earlier messages. The adaptor upserts on
 * (conversation, sequence), so a counter restarting at 1 used to overwrite the first messages.
 */
describe("runTurnPipeline — message sequence after a restart (B1)", () => {
  /** Keeps messages by sequence exactly like the sqlite adaptor: a repeated sequence REPLACES. */
  function upsertingAdaptor(initial: Array<{ role: "user" | "assistant"; content: string; sequence: number }>): StorageAdaptor & { saved: Map<number, string> } {
    const saved = new Map<number, string>(initial.map((m) => [m.sequence, m.content]));
    return {
      saved,
      async saveMessage(_conversationId, message) {
        saved.set(message.sequence, message.content);
      },
      async loadConversation() {
        return {
          conversation: { conversationId: "conv-1", createdAt: "t", updatedAt: "t" },
          messages: [...saved.entries()].sort((a, b) => a[0] - b[0]).map(([sequence, content]) => ({ role: "user" as const, content, turnId: "t", sequence })),
        };
      },
      async saveFeedback() {},
      async deleteConversation() {},
    };
  }

  it("never overwrites stored messages when the Store counter is empty", async () => {
    const storageAdaptor = upsertingAdaptor([
      { role: "user", content: "first question", sequence: 1 },
      { role: "assistant", content: "first answer", sequence: 2 },
      { role: "user", content: "second question", sequence: 3 },
    ]);
    // A brand new Store: this is the state right after a restart.
    const deps = fakeDeps({
      store: new MemoryStore(),
      storageAdaptor,
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      model: mockGenerationModel("fresh answer"),
    });

    await runTurnPipeline(deps, fakeRequest({ message: { content: "third question", source: "user" } }), () => {}, new AbortController().signal);

    assert.equal(storageAdaptor.saved.get(1), "first question");
    assert.equal(storageAdaptor.saved.get(2), "first answer");
    assert.equal(storageAdaptor.saved.get(3), "second question");
    assert.equal(storageAdaptor.saved.get(4), "third question");
    assert.equal(storageAdaptor.saved.get(5), "fresh answer");
  });

  it("keeps counting from the Store counter when it is already ahead of what is stored", async () => {
    const store = new MemoryStore();
    await store.set("messageSequence:conv-1", 10);
    const storageAdaptor = upsertingAdaptor([{ role: "user", content: "old", sequence: 1 }]);
    const deps = fakeDeps({
      store,
      storageAdaptor,
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      model: mockGenerationModel("answer"),
    });

    await runTurnPipeline(deps, fakeRequest(), () => {}, new AbortController().signal);

    assert.equal(storageAdaptor.saved.get(11), "current turn's message");
    assert.equal(storageAdaptor.saved.get(1), "old");
  });
});

/** S7: the per-conversation counters used to live forever. */
describe("runTurnPipeline — sequence counters expire (S7)", () => {
  it("gives turnSequence and messageSequence a time to live", async () => {
    const ttls = new Map<string, number | undefined>();
    class SpyStore extends MemoryStore {
      override async incr(key: string, ttlSeconds?: number) {
        ttls.set(key, ttlSeconds);
        return super.incr(key);
      }
    }
    const deps = fakeDeps({
      store: new SpyStore(),
      storageAdaptor: {
        async saveMessage() {},
        async loadConversation() { return null; },
        async saveFeedback() {},
        async deleteConversation() {},
      },
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      model: mockGenerationModel("answer"),
    });

    await runTurnPipeline(deps, fakeRequest(), () => {}, new AbortController().signal);

    const turnTtl = ttls.get("turnSequence:conv-1");
    const messageTtl = ttls.get("messageSequence:conv-1");
    assert.ok(typeof turnTtl === "number" && turnTtl > 0, "turnSequence must expire");
    assert.ok(typeof messageTtl === "number" && messageTtl > 0, "messageSequence must expire");
  });
});

/**
 * B2: a `null` from `verifyAuth` is an anonymous visitor, not a rejection. S4: with `verifyAuth`
 * configured, a conversation belongs to the first verified user who speaks in it.
 */
describe("runTurnPipeline — anonymous callers and conversation ownership (B2, S4)", () => {
  function depsWithVerifyAuth(verifyAuth: TurnPipelineDeps<unknown>["verifyAuth"], store: Store = new MemoryStore()): TurnPipelineDeps<unknown> {
    return fakeDeps({
      store,
      verifyAuth,
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      // A function, so every turn gets a fresh single-use mock stream.
      model: () => mockGenerationModel("hello"),
    });
  }

  async function run(deps: TurnPipelineDeps<unknown>, request: ChatTurnRequest): Promise<ChatStreamMessage[]> {
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, request, (m) => messages.push(m), new AbortController().signal);
    return messages;
  }

  it("B2: lets an anonymous visitor chat when verifyAuth returns null, with authUser undefined", async () => {
    let seenAuthUser: unknown = "not-called";
    const deps = fakeDeps({
      store: new MemoryStore(),
      verifyAuth: async () => null,
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      model: (context) => {
        seenAuthUser = context.authUser;
        return mockGenerationModel("hello");
      },
    });

    const messages = await run(deps, fakeRequest());

    assert.equal(messages.some((m) => m.event.type === "error"), false, "an anonymous visitor must not be rejected");
    assert.equal(messages.some((m) => m.event.type === "text" && m.event.content === "hello"), true);
    assert.equal(seenAuthUser, undefined);
  });

  it("B2: an error thrown by verifyAuth itself still fails the turn, with a generic message", async () => {
    const original = console.error;
    console.error = () => {};
    try {
      const deps = depsWithVerifyAuth(async () => {
        throw new Error("identity service unreachable at 10.0.0.9");
      });
      const messages = await run(deps, fakeRequest());
      const error = messages.find((m) => m.event.type === "error");
      assert.ok(error && error.event.type === "error");
      assert.equal(error.event.error.message.includes("10.0.0.9"), false);
    } finally {
      console.error = original;
    }
  });

  it("S4: another user, and an anonymous caller, cannot use a conversation a user owns", async () => {
    const store = new MemoryStore();
    const asAlice = depsWithVerifyAuth(async () => ({ id: "alice" }), store);
    const asBob = depsWithVerifyAuth(async () => ({ id: "bob" }), store);
    const asAnonymous = depsWithVerifyAuth(async () => null, store);

    const first = await run(asAlice, fakeRequest({ turnId: "t1" }));
    assert.equal(first.some((m) => m.event.type === "error"), false);

    for (const [name, deps] of [["bob", asBob], ["anonymous", asAnonymous]] as const) {
      const messages = await run(deps, fakeRequest({ turnId: `t-${name}` }));
      const error = messages.find((m) => m.event.type === "error");
      assert.ok(error && error.event.type === "error", `${name} must be refused`);
      assert.equal(error.event.error.category, "authz");
      assert.equal(error.event.error.code, "conversation_not_available");
      assert.equal(messages.some((m) => m.event.type === "text"), false, `${name} must not reach the model`);
    }

    const again = await run(asAlice, fakeRequest({ turnId: "t2" }));
    assert.equal(again.some((m) => m.event.type === "error"), false, "the owner can keep chatting");
  });

  it("S4: a user who logs in during an anonymous conversation becomes its owner", async () => {
    const store = new MemoryStore();
    const anonymous = depsWithVerifyAuth(async () => null, store);
    const alice = depsWithVerifyAuth(async () => ({ id: "alice" }), store);
    const bob = depsWithVerifyAuth(async () => ({ id: "bob" }), store);

    assert.equal((await run(anonymous, fakeRequest({ turnId: "t1" }))).some((m) => m.event.type === "error"), false);
    assert.equal((await run(alice, fakeRequest({ turnId: "t2" }))).some((m) => m.event.type === "error"), false);
    assert.equal((await run(bob, fakeRequest({ turnId: "t3" }))).some((m) => m.event.type === "error"), true);
  });
});

/**
 * The widget's `features.startOnOpen` sends an empty turn with the reserved `__start__`
 * selection, meant for the guided server. The LLM server must answer it with nothing but `done`.
 */
describe("runTurnPipeline — reserved start turn (startOnOpen)", () => {
  it("ignores the empty start turn: only done, no model call, nothing stored", async () => {
    let modelResolved = false;
    let saved = 0;
    const deps = fakeDeps({
      store: new MemoryStore(),
      storageAdaptor: {
        async saveMessage() { saved += 1; },
        async loadConversation() { return null; },
        async saveFeedback() {},
        async deleteConversation() {},
      },
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      model: () => {
        modelResolved = true;
        return mockGenerationModel("should never be used");
      },
    });
    const messages: ChatStreamMessage[] = [];

    await runTurnPipeline(
      deps,
      fakeRequest({ message: { content: "", source: "programmatic", selection: { value: "__start__" } } }),
      (m) => messages.push(m),
      new AbortController().signal,
    );

    assert.deepEqual(messages.map((m) => m.event.type), ["done"]);
    assert.equal(modelResolved, false);
    assert.equal(saved, 0);
  });

  it("does not let a non-empty message hide behind the reserved value", async () => {
    const deps = fakeDeps({
      store: new MemoryStore(),
      tools: [],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      systemPrompt: "x",
      model: () => mockGenerationModel("real answer"),
    });
    const messages: ChatStreamMessage[] = [];
    await runTurnPipeline(
      deps,
      fakeRequest({ message: { content: "hello", source: "user", selection: { value: "__start__" } } }),
      (m) => messages.push(m),
      new AbortController().signal,
    );
    assert.equal(messages.some((m) => m.event.type === "text" && m.event.content === "real answer"), true);
  });
});

describe("runTurnPipeline — the model remembers what it asked (B5)", () => {
  const inputSchema = z.object({ topic: z.string() });

  /** Step one calls `askPincode`; step two says a short line, as a model does after a question. */
  function askingModel(): LanguageModel {
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 2, text: 2, reasoning: undefined },
    };
    return new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "tool-call", toolCallId: "call-1", toolName: "askPincode", input: JSON.stringify({ topic: "delivery" }) },
            { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
          ]),
        },
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "2" },
            { type: "text-delta", id: "2", delta: "One moment." },
            { type: "text-end", id: "2" },
            { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
          ]),
        },
      ],
    });
  }

  const askTool: ToolDefinition<typeof inputSchema> = {
    name: "askPincode",
    description: "Asks the visitor for their pincode.",
    inputSchema,
    async execute() {
      return { ui: { kind: "text_input", label: "What is your pincode?", inputType: "number" } };
    },
  };

  function depsFor(overrides: Partial<TurnPipelineDeps<unknown>>): TurnPipelineDeps<unknown> {
    const store = new MemoryStore();
    const events = new ServerEventBus();
    return fakeDeps({
      store,
      events,
      tools: [askTool],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gateway: new DefaultExecutionGateway({}, store, events),
      systemPrompt: "x",
      model: askingModel(),
      ...overrides,
    });
  }

  it("a tool's `signals` become signal events (invalid ones dropped), and nothing else changes", async () => {
    const signalTool: ToolDefinition<typeof inputSchema> = {
      name: "askPincode",
      description: "Pretends to change the language.",
      inputSchema,
      async execute() {
        return { done: true, signals: [{ name: "sentix.locale", payload: { locale: "hi" } }, { name: "not valid!" }] };
      },
    };
    const deps = depsFor({ tools: [signalTool] });
    const sent: ChatStreamMessage[] = [];
    const original = console.warn;
    console.warn = () => {};
    try {
      await runTurnPipeline(deps, fakeRequest({ turnId: "turn-sig" }), (m) => sent.push(m), new AbortController().signal);
    } finally {
      console.warn = original;
    }
    const signals = sent.map((m) => m.event).filter((e) => e.type === "signal");
    assert.deepEqual(signals, [{ type: "signal", name: "sentix.locale", payload: { locale: "hi" } }]);
  });

  it("tells the page it is signed out when verifyAuth rejects a presented token; quiet for anonymous and valid", async () => {
    const run = async (token: unknown, user: unknown) => {
      const deps = depsFor({ tools: [], verifyAuth: async () => user });
      const sent: ChatStreamMessage[] = [];
      await runTurnPipeline(deps, fakeRequest({ turnId: `turn-${Math.random()}`, ...(token === undefined ? {} : { token }) }), (m) => sent.push(m), new AbortController().signal);
      return sent.map((m) => m.event).filter((e) => e.type === "signal");
    };
    assert.deepEqual(await run("expired", null), [{ type: "signal", name: "sentix.auth", payload: { isAuth: false } }]);
    assert.deepEqual(await run(undefined, null), []);
    assert.deepEqual(await run("", null), []);
    assert.deepEqual(await run("good", { id: "u1" }), []);
  });

  it("client-held mode: the ui event carries a signed note, and the next turn's history contains the question", async () => {
    const deps = depsFor({});
    const sent: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, fakeRequest({ turnId: "turn-1" }), (m) => sent.push(m), new AbortController().signal);

    const uiMessage = sent.find((m) => m.event.type === "ui");
    assert.ok(uiMessage && uiMessage.event.type === "ui");
    assert.ok(uiMessage.event.signed, "the ui event should carry a signed history note");
    assert.match(uiMessage.event.signed.content, /^\[Asked the visitor: "What is your pincode\?"/);

    // The widget holds that entry and sends it back with the visitor's bare answer.
    const history = await loadHistory(
      deps,
      fakeRequest({
        turnId: "turn-2",
        transcriptSoFar: [uiMessage.event.signed, { role: "user", content: "560001", turnId: "turn-2", sequence: 9 }],
      }),
    );
    assert.deepEqual(history.map((h) => h.role), ["assistant", "user"]);
    assert.match(history[0].content, /pincode/);
  });

  it("server-held mode: stores the note as an assistant message and sends no signed copy", async () => {
    const saved: Array<{ role: string; content: string }> = [];
    const storageAdaptor: StorageAdaptor = {
      async saveMessage(_id, message) {
        saved.push({ role: message.role, content: message.content });
      },
      async loadConversation() {
        return null;
      },
      async saveFeedback() {},
      async deleteConversation() {},
    };
    const deps = depsFor({ storageAdaptor });
    const sent: ChatStreamMessage[] = [];
    await runTurnPipeline(deps, fakeRequest({ turnId: "turn-1" }), (m) => sent.push(m), new AbortController().signal);

    const uiMessage = sent.find((m) => m.event.type === "ui");
    assert.ok(uiMessage && uiMessage.event.type === "ui");
    assert.equal(uiMessage.event.signed, undefined);
    assert.ok(saved.some((m) => m.role === "assistant" && m.content.includes("What is your pincode?")));
  });
});

describe("runTurnPipeline — an answer is checked against the question the server sent", () => {
  const inputSchema = z.object({ topic: z.string() });
  const usage = {
    inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 2, text: 2, reasoning: undefined },
  };

  /** Turn one: the model calls `askPincode`, then speaks. Turn two (only if reached): says "Thanks." */
  function scriptedModel(): MockLanguageModelV4 {
    const speak = (text: string) => ({
      stream: convertArrayToReadableStream([
        { type: "stream-start" as const, warnings: [] },
        { type: "text-start" as const, id: "t" },
        { type: "text-delta" as const, id: "t", delta: text },
        { type: "text-end" as const, id: "t" },
        { type: "finish" as const, finishReason: { unified: "stop" as const, raw: undefined }, usage },
      ]),
    });
    return new MockLanguageModelV4({
      doStream: [
        {
          stream: convertArrayToReadableStream([
            { type: "stream-start" as const, warnings: [] },
            { type: "tool-call" as const, toolCallId: "c1", toolName: "askPincode", input: JSON.stringify({ topic: "delivery" }) },
            { type: "finish" as const, finishReason: { unified: "tool-calls" as const, raw: undefined }, usage },
          ]),
        },
        speak("One moment."),
        speak("Thanks."),
      ],
    });
  }

  const askTool: ToolDefinition<typeof inputSchema> = {
    name: "askPincode",
    description: "Asks the visitor for their pincode.",
    inputSchema,
    async execute() {
      return { ui: { kind: "text_input", label: "Pincode?", validations: { pattern: "[0-9]{6}" } } };
    },
  };

  function makeDeps(model: MockLanguageModelV4, tool: ToolDefinition<typeof inputSchema> = askTool): TurnPipelineDeps<unknown> {
    const store = new MemoryStore();
    const events = new ServerEventBus();
    return fakeDeps({
      store,
      events,
      tools: [tool],
      guardrails: { moderation: { categories: OFF_MODERATION } },
      gateway: new DefaultExecutionGateway({}, store, events),
      systemPrompt: "x",
      model,
    });
  }

  async function run(
    deps: TurnPipelineDeps<unknown>,
    turnId: string,
    content: string,
    answer?: boolean,
    extra: { location?: unknown; form?: unknown } = {},
  ): Promise<ChatStreamMessage[]> {
    const sent: ChatStreamMessage[] = [];
    await runTurnPipeline(
      deps,
      fakeRequest({ turnId, message: { content, source: "user", ...(answer ? { answer: true } : {}), ...extra } as ChatTurnRequest["message"] }),
      (m) => sent.push(m),
      new AbortController().signal,
    );
    return sent;
  }

  it("refuses an answer that breaks the card's rule: reason and card again, and the model is not called", async () => {
    const model = scriptedModel();
    const deps = makeDeps(model);
    await run(deps, "turn-1", "ask me");
    const callsAfterQuestion = model.doStreamCalls.length;

    const sent = await run(deps, "turn-2", "12ab", true);
    const kinds = sent.map((m) => m.event.type);
    assert.deepEqual(kinds, ["text", "ui", "done"]);
    assert.equal(model.doStreamCalls.length, callsAfterQuestion, "the model must not run for a refused answer");
    const card = sent[1].event;
    assert.ok(card.type === "ui" && card.block.kind === "text_input");

    // Still pending: a later valid answer goes through to the model and clears the question.
    const ok = await run(deps, "turn-3", "560001", true);
    assert.ok(ok.some((m) => m.event.type === "text" && m.event.content === "Thanks."));
    assert.ok(model.doStreamCalls.length > callsAfterQuestion);
  });

  it("does not hold back a plain typed message or a turn with no pending question", async () => {
    const model = scriptedModel();
    const deps = makeDeps(model);
    await run(deps, "turn-1", "ask me");
    // Typed text is not marked as an answer, so it is never checked.
    const typed = await run(deps, "turn-2", "never mind", false);
    // Turn one used the scripted tool call and "One moment."; this turn reaching the model gets "Thanks.".
    assert.ok(typed.some((m) => m.event.type === "text" && m.event.content === "Thanks."));

    // An answer flagged for a conversation with nothing pending (expired, or forged) just proceeds.
    const fresh = makeDeps(scriptedModel());
    const forged = await run(fresh, "turn-1", "whatever", true);
    assert.ok(forged.some((m) => m.event.type === "ui"));
  });

  describe("a location request", () => {
    const askLocationTool: ToolDefinition<typeof inputSchema> = {
      name: "askPincode",
      description: "Asks the visitor to share their location.",
      inputSchema,
      async execute() {
        return { ui: { kind: "location_request", label: "Where are you?" } };
      },
    };

    it("refuses an answer with no place or an impossible one, with the card again and no model call", async () => {
      const model = scriptedModel();
      const deps = makeDeps(model, askLocationTool);
      const asked = await run(deps, "turn-1", "ask me");
      assert.ok(asked.some((m) => m.event.type === "ui" && m.event.block.kind === "location_request"));
      const callsAfterQuestion = model.doStreamCalls.length;

      for (const location of [undefined, { latitude: 200, longitude: 0 }]) {
        const sent = await run(deps, "turn-2", "", true, { location });
        assert.deepEqual(sent.map((m) => m.event.type), ["text", "ui", "done"]);
        assert.equal(model.doStreamCalls.length, callsAfterQuestion, "the model must not run for a refused answer");
      }
    });

    it("lets a valid place through and writes it into the model's text and the stored history", async () => {
      const model = scriptedModel();
      const deps = makeDeps(model, askLocationTool);
      const saved: Array<{ role: string; content: string }> = [];
      deps.storageAdaptor = {
        async saveMessage(_id, message) {
          saved.push({ role: message.role, content: message.content });
        },
        async loadConversation() {
          return null;
        },
        async saveFeedback() {},
        async deleteConversation() {},
      };
      await run(deps, "turn-1", "ask me");
      const callsAfterQuestion = model.doStreamCalls.length;

      const sent = await run(deps, "turn-2", "", true, { location: { latitude: 12.97, longitude: 77.59, name: "Cafe Roma" } });
      assert.ok(sent.some((m) => m.event.type === "text" && m.event.content === "Thanks."));
      assert.ok(model.doStreamCalls.length > callsAfterQuestion);
      // The last user message the model was given carries the place, built from the structured field.
      const prompt = JSON.stringify(model.doStreamCalls[model.doStreamCalls.length - 1].prompt);
      assert.match(prompt, /Shared location: 12\.97, 77\.59 \(Cafe Roma\)/);
      assert.ok(saved.some((m) => m.role === "user" && m.content === "Shared location: 12.97, 77.59 (Cafe Roma)"));
    });

    it("does not put the coordinates into any server event", async () => {
      const model = scriptedModel();
      const deps = makeDeps(model, askLocationTool);
      const emitted: string[] = [];
      for (const name of ["turnDone", "llmCall", "toolCall", "audit"] as const) {
        deps.events.on(name, (payload) => emitted.push(JSON.stringify(payload)));
      }
      await run(deps, "turn-1", "ask me");
      await run(deps, "turn-2", "", true, { location: { latitude: 12.97, longitude: 77.59 } });
      assert.equal(emitted.some((e) => e.includes("12.97") || e.includes("77.59")), false);
    });
  });

  describe("a form", () => {
    const askFormTool: ToolDefinition<typeof inputSchema> = {
      // The scripted model always calls the tool named "askPincode", whatever it asks.
      name: "askPincode",
      description: "Asks the visitor to fill in a booking form.",
      inputSchema,
      async execute() {
        return {
          ui: {
            kind: "form",
            label: "Book a visit",
            fields: [
              { key: "email", kind: "text_input", label: "Email", inputType: "email" },
              { key: "plan", kind: "options", label: "Plan", options: [{ label: "Basic", value: "basic" }, { label: "Pro", value: "pro" }] },
            ],
          },
        };
      },
    };

    it("refuses an answer that breaks a field's rules or adds a field, with the form again and no model call", async () => {
      const model = scriptedModel();
      const deps = makeDeps(model, askFormTool);
      const asked = await run(deps, "turn-1", "book me in");
      assert.ok(asked.some((m) => m.event.type === "ui" && m.event.block.kind === "form"));
      const callsAfterQuestion = model.doStreamCalls.length;

      const refused: unknown[] = [
        undefined,
        { email: "not an email", plan: "pro" },
        { email: "me@example.com", plan: "gold" },
        { email: "me@example.com", plan: "pro", extra: "x" },
      ];
      for (const form of refused) {
        const sent = await run(deps, "turn-2", "", true, { form });
        assert.deepEqual(sent.map((m) => m.event.type), ["text", "ui", "done"]);
        assert.equal(model.doStreamCalls.length, callsAfterQuestion, "the model must not run for a refused answer");
      }
    });

    it("lets a valid form through and writes the answers into the model's text and the stored history", async () => {
      const model = scriptedModel();
      const deps = makeDeps(model, askFormTool);
      const saved: Array<{ role: string; content: string }> = [];
      deps.storageAdaptor = {
        async saveMessage(_id, message) {
          saved.push({ role: message.role, content: message.content });
        },
        async loadConversation() {
          return null;
        },
        async saveFeedback() {},
        async deleteConversation() {},
      };
      await run(deps, "turn-1", "book me in");
      const callsAfterQuestion = model.doStreamCalls.length;

      const sent = await run(deps, "turn-2", "", true, { form: { email: "me@example.com", plan: "pro" } });
      assert.ok(sent.some((m) => m.event.type === "text" && m.event.content === "Thanks."));
      assert.ok(model.doStreamCalls.length > callsAfterQuestion);
      const prompt = JSON.stringify(model.doStreamCalls[model.doStreamCalls.length - 1].prompt);
      assert.match(prompt, /Submitted form: email: me@example\.com; plan: pro/);
      assert.ok(saved.some((m) => m.role === "user" && m.content === "Submitted form: email: me@example.com; plan: pro"));
    });

    it("does not put the answers into any server event", async () => {
      const model = scriptedModel();
      const deps = makeDeps(model, askFormTool);
      const emitted: string[] = [];
      for (const name of ["turnDone", "llmCall", "toolCall", "audit"] as const) {
        deps.events.on(name, (payload) => emitted.push(JSON.stringify(payload)));
      }
      await run(deps, "turn-1", "book me in");
      await run(deps, "turn-2", "", true, { form: { email: "me@example.com", plan: "pro" } });
      assert.equal(emitted.some((e) => e.includes("me@example.com")), false);
    });
  });
});
