import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { GatewayContext, Store, ToolDefinition } from "@sentix-ai/types";
import { DefaultExecutionGateway } from "./execution-gateway.js";
import { ServerEventBus } from "../server-event-bus.js";

function fakeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: "testTool",
    description: "A tool for tests",
    inputSchema: z.object({ x: z.string() }),
    outputSchema: z.object({ y: z.string() }),
    async execute() {
      return { y: "ok" };
    },
    ...overrides,
  };
}

function fakeContext(authUser?: unknown): GatewayContext {
  return { conversationId: "c1", turnId: "t1", toolCallId: "call1", signal: new AbortController().signal, authUser };
}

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

describe("DefaultExecutionGateway.authorize", () => {
  it("requiresAuth: true, authUser present -> passes", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    await assert.doesNotReject(gateway.authorize(fakeTool({ requiresAuth: true }), fakeContext({ id: "u1" })));
  });

  it("requiresAuth: true, authUser absent -> rejects", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    await assert.rejects(gateway.authorize(fakeTool({ requiresAuth: true }), fakeContext(undefined)));
  });

  it("requiresAuth: false, authUser present -> passes", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    await assert.doesNotReject(gateway.authorize(fakeTool({ requiresAuth: false }), fakeContext({ id: "u1" })));
  });

  it("requiresAuth: false, authUser absent -> passes (the token-presence reading would wrongly gate this)", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    await assert.doesNotReject(gateway.authorize(fakeTool({ requiresAuth: false }), fakeContext(undefined)));
  });

  it("emits an audit event for both the authorized and denied outcomes", async () => {
    const events = new ServerEventBus();
    const seen: string[] = [];
    events.on("audit", (payload) => seen.push(payload.decision));
    const gateway = new DefaultExecutionGateway({}, null, events);
    await gateway.authorize(fakeTool({ requiresAuth: false }), fakeContext());
    await assert.rejects(gateway.authorize(fakeTool({ requiresAuth: true }), fakeContext()));
    assert.deepEqual(seen, ["authorized", "denied"]);
  });
});

describe("DefaultExecutionGateway idempotency", () => {
  it("without a Store, always reports not-already-executed", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    await gateway.recordExecution("call1", { y: "result" });
    const check = await gateway.checkIdempotency("call1");
    assert.equal(check.alreadyExecuted, false);
  });

  it("with a Store, recordExecution then checkIdempotency round-trips the result", async () => {
    const gateway = new DefaultExecutionGateway({}, new MemoryStore(), new ServerEventBus());
    await gateway.recordExecution("call1", { y: "result" });
    const check = await gateway.checkIdempotency("call1");
    assert.equal(check.alreadyExecuted, true);
    assert.deepEqual(check.result, { y: "result" });
  });

  it("a different toolCallId is unaffected", async () => {
    const gateway = new DefaultExecutionGateway({}, new MemoryStore(), new ServerEventBus());
    await gateway.recordExecution("call1", { y: "result" });
    const check = await gateway.checkIdempotency("call2");
    assert.equal(check.alreadyExecuted, false);
  });
});

describe("DefaultExecutionGateway validation", () => {
  it("validateInput throws on a schema mismatch", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.throws(() => gateway.validateInput(fakeTool(), { x: 42 }));
  });

  it("validateInput passes a matching input", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.doesNotThrow(() => gateway.validateInput(fakeTool(), { x: "hello" }));
  });

  it("validateOutput is a no-op when the tool declared no outputSchema", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.doesNotThrow(() => gateway.validateOutput(fakeTool({ outputSchema: undefined }), { anything: "goes" }));
  });

  it("validateOutput throws on a schema mismatch when outputSchema is declared", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.throws(() => gateway.validateOutput(fakeTool(), { y: 42 }));
  });
});

describe("DefaultExecutionGateway.extractUiBlock", () => {
  it("returns undefined when the output has no ui field at all", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.equal(gateway.extractUiBlock(fakeTool(), { y: "ok" }), undefined);
  });

  it("returns undefined for non-object output", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.equal(gateway.extractUiBlock(fakeTool(), "plain string"), undefined);
    assert.equal(gateway.extractUiBlock(fakeTool(), null), undefined);
  });

  it("extracts a well-formed download_artifact block", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const block = { kind: "download_artifact", filename: "invoice.pdf", mimeType: "application/pdf", size: 1024, url: "https://example.com/f" };
    assert.deepEqual(gateway.extractUiBlock(fakeTool(), { ui: block }), block);
  });

  it("extracts a well-formed request_original_attachment block", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const block = { kind: "request_original_attachment", attachmentId: "a1" };
    assert.deepEqual(gateway.extractUiBlock(fakeTool(), { ui: block }), block);
  });

  it("extracts a well-formed text_input block alongside other domain fields", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const block = { kind: "text_input", label: "What's your pincode?" };
    assert.deepEqual(gateway.extractUiBlock(fakeTool(), { ticketId: "t1", ui: block }), block);
  });

  it("passes through an unrecognized kind (forward-compatible UnknownUiBlock)", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const block = { kind: "future_block", whatever: true };
    assert.deepEqual(gateway.extractUiBlock(fakeTool(), { ui: block }), block);
  });

  it("throws when ui is present but malformed (e.g. download_artifact missing url)", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const malformed = { kind: "download_artifact", filename: "f.pdf", mimeType: "application/pdf", size: 10 };
    assert.throws(() => gateway.extractUiBlock(fakeTool(), { ui: malformed }), /malformed ui block/);
  });

  it("throws when ui has no recognizable kind", () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    assert.throws(() => gateway.extractUiBlock(fakeTool(), { ui: { not: "a block" } }), /malformed ui block/);
  });
});

describe("DefaultExecutionGateway.withTimeout", () => {
  it("resolves normally when the work finishes before the timeout", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const result = await gateway.withTimeout(Promise.resolve("done"), 1000);
    assert.equal(result, "done");
  });

  it("rejects with a timeout ChatRuntimeError when the work is too slow", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const neverResolves = new Promise<string>(() => {});
    await assert.rejects(gateway.withTimeout(neverResolves, 10), /Exceeded 10ms/);
  });

  it("a non-positive timeoutMs is treated as no timeout at all", async () => {
    const gateway = new DefaultExecutionGateway({}, null, new ServerEventBus());
    const result = await gateway.withTimeout(Promise.resolve("done"), 0);
    assert.equal(result, "done");
  });
});
