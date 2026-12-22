import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import type { Store, WhatsAppConfig } from "@sentix-ai/types";
import { createWhatsAppHandler, WHATSAPP_WEBHOOK_PATH } from "./whatsapp-adapter.js";
import { ServerEventBus } from "../server-event-bus.js";

const CONFIG: WhatsAppConfig = { appSecret: "app-secret", accessToken: "token", phoneNumberId: "phone-id", verifyToken: "verify-me" };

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

/** Minimal fake `IncomingMessage` — GET requests need no body; POST tests call `.emitBody()`
 *  themselves once the handler has attached its `"data"`/`"end"` listeners. */
function fakeReq(method: string, url: string, headers: Record<string, string> = {}): IncomingMessage & { emitBody: (body: Buffer) => void } {
  const emitter = new EventEmitter() as unknown as IncomingMessage & EventEmitter & { emitBody: (body: Buffer) => void };
  Object.assign(emitter, { method, url, headers, destroy: () => {} });
  emitter.emitBody = (body: Buffer) => {
    queueMicrotask(() => {
      emitter.emit("data", body);
      emitter.emit("end");
    });
  };
  return emitter;
}

/** Minimal fake `ServerResponse` — just enough of the surface `whatsapp-adapter.ts` actually
 *  calls (`writeHead`, `end`, `headersSent`, `writableEnded`) to assert on the outcome. */
function fakeRes(): ServerResponse & { statusCode?: number; body?: string } {
  const res = {
    headersSent: false,
    writableEnded: false,
    statusCode: undefined as number | undefined,
    body: undefined as string | undefined,
    writeHead(status: number) {
      this.statusCode = status;
      this.headersSent = true;
      return this;
    },
    end(chunk?: string) {
      if (chunk !== undefined) this.body = chunk;
      this.writableEnded = true;
      return this;
    },
  };
  return res as unknown as ServerResponse & { statusCode?: number; body?: string };
}

function signedBody(payload: unknown, secret = CONFIG.appSecret): { raw: Buffer; signature: string } {
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  return { raw, signature: `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}` };
}

function textMessagePayload(waMessageId: string, from: string, body: string): unknown {
  return { object: "whatsapp_business_account", entry: [{ changes: [{ value: { messages: [{ id: waMessageId, from, timestamp: "1", type: "text", text: { body } }] } }] }] };
}

describe("createWhatsAppHandler — routing", () => {
  it("responds 404 for a path other than the fixed webhook path", async () => {
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn: async () => {} });
    const req = fakeReq("GET", "/something/else");
    const res = fakeRes();
    handler(req, res);
    await flush();
    assert.equal(res.statusCode, 404);
  });
});

describe("createWhatsAppHandler — GET verification", () => {
  it("echoes the challenge back when mode/token match", async () => {
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn: async () => {} });
    const req = fakeReq("GET", `${WHATSAPP_WEBHOOK_PATH}?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=abc123`);
    const res = fakeRes();
    handler(req, res);
    await flush();
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, "abc123");
  });

  it("rejects a wrong verify_token", async () => {
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn: async () => {} });
    const req = fakeReq("GET", `${WHATSAPP_WEBHOOK_PATH}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123`);
    const res = fakeRes();
    handler(req, res);
    await flush();
    assert.equal(res.statusCode, 403);
  });
});

describe("createWhatsAppHandler — POST events", () => {
  it("rejects a request with an invalid/missing signature before doing any processing", async () => {
    let runTurnCalled = false;
    const handler = createWhatsAppHandler({
      whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(),
      runTurn: async () => { runTurnCalled = true; },
    });
    const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": "sha256=deadbeef" });
    const res = fakeRes();
    handler(req, res);
    req.emitBody(Buffer.from(JSON.stringify(textMessagePayload("w1", "155", "hi")), "utf8"));
    await flush();
    assert.equal(res.statusCode, 401);
    assert.equal(runTurnCalled, false);
  });

  it("processes a validly-signed message: calls runTurn with the right request and responds 200", async () => {
    const seen: ChatTurnRequest[] = [];
    const handler = createWhatsAppHandler({
      whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(),
      runTurn: async (request) => { seen.push(request); },
    });
    const { raw, signature } = signedBody(textMessagePayload("w1", "15551234567", "hello"));
    const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
    const res = fakeRes();
    handler(req, res);
    req.emitBody(raw);
    await flush();

    assert.equal(res.statusCode, 200);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].message.content, "hello");
    // Default identity mapping (no mapIdentity configured): phone number used directly.
    assert.equal(seen[0].conversationId, "15551234567");
    assert.equal(seen[0].token, "15551234567");
  });

  it("honors a custom mapIdentity hook", async () => {
    const seen: ChatTurnRequest[] = [];
    const whatsapp: WhatsAppConfig = { ...CONFIG, mapIdentity: (phone) => ({ conversationId: `custom-${phone}`, token: { userId: phone } }) };
    const handler = createWhatsAppHandler({
      whatsapp, store: new MemoryStore(), events: new ServerEventBus(),
      runTurn: async (request) => { seen.push(request); },
    });
    const { raw, signature } = signedBody(textMessagePayload("w1", "155", "hi"));
    const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
    const res = fakeRes();
    handler(req, res);
    req.emitBody(raw);
    await flush();

    assert.equal(seen[0].conversationId, "custom-155");
    assert.deepEqual(seen[0].token, { userId: "155" });
  });

  it("does not re-process a message id it has already seen (de-duplication)", async () => {
    let callCount = 0;
    const store = new MemoryStore();
    const buildHandler = () => createWhatsAppHandler({ whatsapp: CONFIG, store, events: new ServerEventBus(), runTurn: async () => { callCount++; } });
    const payload = textMessagePayload("same-id", "155", "hi");

    for (let i = 0; i < 2; i++) {
      const { raw, signature } = signedBody(payload);
      const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
      const res = fakeRes();
      buildHandler()(req, res);
      req.emitBody(raw);
      await flush();
      assert.equal(res.statusCode, 200);
    }
    assert.equal(callCount, 1);
  });

  it("still responds 200 when one message's turn fails, and isolates the failure from other messages in the batch", async () => {
    const processed: string[] = [];
    const auditEvents: string[] = [];
    const events = new ServerEventBus();
    events.on("audit", (payload) => auditEvents.push(payload.detail ?? ""));
    const handler = createWhatsAppHandler({
      whatsapp: CONFIG, store: new MemoryStore(), events,
      runTurn: async (request) => {
        if (request.message.content === "boom") throw new Error("simulated turn failure");
        processed.push(request.message.content);
      },
    });
    const payload = {
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: { messages: [
        { id: "m1", from: "155", timestamp: "1", type: "text", text: { body: "boom" } },
        { id: "m2", from: "156", timestamp: "1", type: "text", text: { body: "fine" } },
      ] } }] }],
    };
    const { raw, signature } = signedBody(payload);
    const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
    const res = fakeRes();
    handler(req, res);
    req.emitBody(raw);
    await flush();

    assert.equal(res.statusCode, 200);
    assert.deepEqual(processed, ["fine"]);
    assert.ok(auditEvents.some((d) => d.includes("simulated turn failure")));
  });
});

/** Lets the handler's internal chain of promises (readRawBody -> signature check -> JSON.parse
 *  -> per-message processing) actually run before assertions — `handler(req, res)` fires and
 *  forgets a `void handleRequest(...).catch(...)` internally, so tests can't just `await` the
 *  call itself. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}
