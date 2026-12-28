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

// Every handled message makes a "typing…" call to the Graph API. Tests that do not pass their own
// `fetchImpl` must never reach the real network, so the global one is replaced for this file (each
// test file runs in its own process). The channel reads `fetch` when the handler is created, which
// happens inside each test, after this line.
globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;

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

  describe("resolveLocale", () => {
    /** Runs one inbound message through a handler built with `whatsapp` and returns the turn request. */
    async function requestFor(whatsapp: WhatsAppConfig): Promise<ChatTurnRequest> {
      const seen: ChatTurnRequest[] = [];
      const handler = createWhatsAppHandler({
        whatsapp, store: new MemoryStore(), events: new ServerEventBus(),
        runTurn: async (request) => { seen.push(request); },
      });
      const { raw, signature } = signedBody(textMessagePayload("w-" + Math.random(), "155", "hi"));
      const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
      handler(req, fakeRes());
      req.emitBody(raw);
      await flush();
      return seen[0];
    }

    it("passes the resolved language to the turn, looked up by the sender's number", async () => {
      const looked: string[] = [];
      const request = await requestFor({ ...CONFIG, resolveLocale: async (phone) => { looked.push(phone); return "hi-IN"; } });
      assert.equal(request.locale, "hi-IN");
      assert.deepEqual(looked, ["155"]);
    });

    it("sends no locale when none is configured, or the resolver has nothing", async () => {
      assert.equal((await requestFor(CONFIG)).locale, undefined);
      assert.equal((await requestFor({ ...CONFIG, resolveLocale: () => undefined })).locale, undefined);
    });

    it("ignores an invalid tag and never fails the message when the resolver throws or rejects", async () => {
      assert.equal((await requestFor({ ...CONFIG, resolveLocale: () => "<script>" })).locale, undefined);
      const original = console.error;
      console.error = () => {};
      try {
        assert.equal((await requestFor({ ...CONFIG, resolveLocale: () => { throw new Error("db down"); } })).locale, undefined);
        const rejected = await requestFor({ ...CONFIG, resolveLocale: () => Promise.reject(new Error("db down")) });
        assert.equal(rejected.message.content, "hi", "the message is still processed");
        assert.equal(rejected.locale, undefined);
      } finally {
        console.error = original;
      }
    });
  });

  describe("words", () => {
    it("is called once per message with the language, the sender, the conversation and the token", async () => {
      const contexts: unknown[] = [];
      const seen: ChatTurnRequest[] = [];
      const whatsapp: WhatsAppConfig = {
        ...CONFIG,
        resolveLocale: () => "hi",
        mapIdentity: (phone) => ({ conversationId: "conv-" + phone, token: "tok" }),
        words: (context) => { contexts.push(context); return { cancelled: "रद्द कर दिया।" }; },
      };
      const handler = createWhatsAppHandler({
        whatsapp, store: new MemoryStore(), events: new ServerEventBus(),
        runTurn: async (request) => { seen.push(request); },
      });
      const { raw, signature } = signedBody(textMessagePayload("w-words", "155", "hello"));
      const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
      handler(req, fakeRes());
      req.emitBody(raw);
      await flush();
      assert.deepEqual(contexts, [{ locale: "hi", waPhoneNumber: "155", conversationId: "conv-155", token: "tok" }]);
      assert.equal(seen[0].locale, "hi", "the same language reaches the turn");
    });

    it("a words resolver that throws never fails the message: it is processed with English words", async () => {
      const seen: ChatTurnRequest[] = [];
      const whatsapp: WhatsAppConfig = { ...CONFIG, words: () => { throw new Error("lookup failed"); } };
      const handler = createWhatsAppHandler({
        whatsapp, store: new MemoryStore(), events: new ServerEventBus(),
        runTurn: async (request) => { seen.push(request); },
      });
      const { raw, signature } = signedBody(textMessagePayload("w-words-2", "155", "hello"));
      const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
      const original = console.error;
      console.error = () => {};
      try {
        handler(req, fakeRes());
        req.emitBody(raw);
        await flush();
      } finally {
        console.error = original;
      }
      assert.equal(seen.length, 1);
      assert.equal(seen[0].message.content, "hello");
    });
  });

  describe("renderMedia", () => {
    const media = { kind: "media", type: "image", url: "https://example.com/a.jpg", caption: "Front" } as const;

    /** Runs a turn that shows one media block; returns the Graph API call bodies it caused. */
    async function sentFor(whatsapp: WhatsAppConfig): Promise<Array<Record<string, unknown>>> {
      const sent: Array<Record<string, unknown>> = [];
      const fetchImpl = (async (_url: string, init?: RequestInit) => {
        if (typeof init?.body === "string") sent.push(JSON.parse(init.body));
        return new Response("{}", { status: 200 });
      }) as typeof fetch;
      const handler = createWhatsAppHandler({
        whatsapp, store: new MemoryStore(), events: new ServerEventBus(), fetchImpl,
        runTurn: async (request, emitMessage) => {
          emitMessage({ conversationId: request.conversationId, turnId: request.turnId, turnSequence: 1, timestamp: "t", event: { type: "ui", block: media } });
        },
      });
      const { raw, signature } = signedBody(textMessagePayload("w-" + Math.random(), "155", "hi"));
      const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
      handler(req, fakeRes());
      req.emitBody(raw);
      await flush();
      return sent.filter((body) => body.type === "image");
    }

    it("sends the picture itself when no hook is set", async () => {
      assert.equal((await sentFor(CONFIG)).length, 1);
    });

    it("a hook that returns true has sent it, so the built-in delivery is skipped; it is told who and what", async () => {
      const calls: unknown[] = [];
      const images = await sentFor({ ...CONFIG, renderMedia: (block, context) => { calls.push({ url: block.url, ...context }); return true; } });
      assert.equal(images.length, 0);
      assert.deepEqual(calls, [{ url: "https://example.com/a.jpg", waPhoneNumber: "155", conversationId: "155" }]);
    });

    it("a hook that returns false, or throws, lets the built-in delivery run", async () => {
      assert.equal((await sentFor({ ...CONFIG, renderMedia: () => false })).length, 1);
      const original = console.error;
      console.error = () => {};
      try {
        assert.equal((await sentFor({ ...CONFIG, renderMedia: () => { throw new Error("upload failed"); } })).length, 1);
      } finally {
        console.error = original;
      }
    });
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

/** A recorded Graph API call: the JSON body that was sent. */
type SentBody = Record<string, any>;

/**
 * A `fetch` stand-in that accepts every call. Sent messages are recorded in `sent`, in order, and
 * answered the way Meta does, with an id (`wamid.out.1`, `wamid.out.2`, ...). The "typing…" calls
 * (mark as read) are recorded apart in `typing`, so tests about messages are not disturbed by them.
 * `failTyping` makes those calls fail, to show that a failure never blocks a turn.
 */
function recordingFetch(options: { failTyping?: boolean } = {}): { fetchImpl: typeof fetch; sent: SentBody[]; typing: SentBody[]; log: string[] } {
  const sent: SentBody[] = [];
  const typing: SentBody[] = [];
  /** Every call in the order it happened: "typing" or "send". */
  const log: string[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(init?.body as string) as SentBody;
    if (body.status === "read") {
      log.push("typing");
      typing.push(body);
      return options.failTyping ? new Response("nope", { status: 400 }) : new Response('{"success":true}', { status: 200 });
    }
    log.push("send");
    sent.push(body);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${sent.length}` }] }), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, sent, typing, log };
}

/** Delivers one signed webhook POST made of the given raw messages and waits for it to finish. */
async function deliver(handler: ReturnType<typeof createWhatsAppHandler>, messages: unknown[]): Promise<ServerResponse & { statusCode?: number }> {
  const payload = { object: "whatsapp_business_account", entry: [{ changes: [{ value: { messages } }] }] };
  const { raw, signature } = signedBody(payload);
  const req = fakeReq("POST", WHATSAPP_WEBHOOK_PATH, { "x-hub-signature-256": signature });
  const res = fakeRes();
  handler(req, res);
  req.emitBody(raw);
  await flush();
  return res;
}

const textMsg = (id: string, body: string) => ({ id, from: "155", timestamp: "1", type: "text", text: { body } });
const tapMsg = (id: string, value: string, title: string) => ({
  id, from: "155", timestamp: "1", type: "interactive", interactive: { button_reply: { id: value, title } },
});
const imageMsg = (id: string) => ({ id, from: "155", timestamp: "1", type: "image", image: { id: "media-1", mime_type: "image/jpeg" } });

/** A model-free `runTurn` stand-in: records each request and, for the turn numbers given, emits
 *  the block the test wants the visitor to be asked. */
function scriptedTurns(blocks: Record<number, unknown>): { runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"]; seen: ChatTurnRequest[] } {
  const seen: ChatTurnRequest[] = [];
  const runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"] = async (request, emit) => {
    seen.push(request);
    const block = blocks[seen.length - 1];
    if (block) {
      emit({ conversationId: request.conversationId, turnId: request.turnId, turnSequence: 1, timestamp: "t", event: { type: "ui", block } as never });
    }
  };
  return { runTurn, seen };
}

const twelveOptions = Array.from({ length: 12 }, (_, i) => ({ label: `Option ${i + 1}`, value: `v${i + 1}` }));

describe("createWhatsAppHandler — answering a question", () => {
  it("marks a typed reply to a text question as the answer, once", async () => {
    const { fetchImpl, sent } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "text_input", label: "Your email?", inputType: "email" } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I need help")]);
    assert.match(sent[0]!.text.body, /Your email\?/, "the question went out with its hint");
    assert.equal(seen[0]!.message.answer, undefined, "the first message is a normal one");

    await deliver(handler, [textMsg("m2", "me@example.com")]);
    assert.equal(seen[1]!.message.answer, true);

    await deliver(handler, [textMsg("m3", "thanks, another thing")]);
    assert.equal(seen[2]!.message.answer, undefined, "after the answer, the next message is normal again");
  });

  it("marks a button tap as an answer", async () => {
    const { fetchImpl } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({});
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [tapMsg("m1", "yes", "Yes")]);
    assert.deepEqual(seen[0]!.message.selection, { value: "yes" });
    assert.equal(seen[0]!.message.answer, true);
  });

  it("reads a number as the option when the options went out as numbered text", async () => {
    const { fetchImpl, sent } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "options", label: "Pick", options: twelveOptions } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "hi")]);
    assert.equal(sent[0]!.type, "text");
    await deliver(handler, [textMsg("m2", "3")]);
    assert.deepEqual(seen[1]!.message.selection, { value: "v3" });
    assert.equal(seen[1]!.message.answer, true);
  });

  it("keeps a refused question waiting when the server asks it again", async () => {
    const { fetchImpl } = recordingFetch();
    const ask = { kind: "text_input", label: "Your email?" };
    const { runTurn, seen } = scriptedTurns({ 0: ask, 1: ask });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [textMsg("m1", "hi")]);
    await deliver(handler, [textMsg("m2", "not an email")]);
    await deliver(handler, [textMsg("m3", "me@example.com")]);
    assert.equal(seen[1]!.message.answer, true);
    assert.equal(seen[2]!.message.answer, true, "the re-sent question is still the one being answered");
  });

  it("refuses a file nobody asked for, without a turn or a download", async () => {
    const { fetchImpl, sent } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({});
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [imageMsg("m1")]);
    assert.equal(seen.length, 0);
    assert.equal(sent.length, 1, "only the polite refusal went out; nothing was downloaded");
    assert.match(sent[0]!.text.body, /can't take files/);
  });

  it("cancel drops the waiting question and says so, with no turn", async () => {
    const { fetchImpl, sent } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "text_input", label: "Your email?" } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [textMsg("m1", "hi")]);
    await deliver(handler, [textMsg("m2", "cancel")]);
    assert.equal(seen.length, 1);
    assert.match(sent[sent.length - 1]!.text.body, /cancelled/);
    await deliver(handler, [textMsg("m3", "hello again")]);
    assert.equal(seen[1]!.message.answer, undefined);
  });

  it("with cancelText set (guided), cancel runs as that message", async () => {
    const { fetchImpl } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "text_input", label: "Your email?" } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl, cancelText: "menu" });
    await deliver(handler, [textMsg("m1", "hi")]);
    await deliver(handler, [textMsg("m2", "cancel")]);
    assert.equal(seen[1]!.message.content, "menu");
    assert.equal(seen[1]!.message.answer, undefined);
  });

  it("a shared location answers a location request, and the place is passed as message.location", async () => {
    const { fetchImpl, sent } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "location_request", label: "Where should we deliver?" } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I want a delivery")]);
    assert.equal(sent[0]!.interactive.type, "location_request_message");

    const place = { latitude: 12.97, longitude: 77.59, name: "Cafe Roma", address: "12 Main St" };
    await deliver(handler, [{ id: "m2", from: "155", timestamp: "1", type: "location", location: place }]);
    assert.deepEqual(seen[1]!.message.location, place);
    assert.equal(seen[1]!.message.answer, true);
    assert.equal(seen[1]!.message.content, "", "the coordinates travel in the field, never in the text");

    // Once answered, a location sent on its own is a normal message that still carries the place.
    await deliver(handler, [{ id: "m3", from: "155", timestamp: "1", type: "location", location: { latitude: 1, longitude: 2 } }]);
    assert.deepEqual(seen[2]!.message.location, { latitude: 1, longitude: 2 });
    assert.equal(seen[2]!.message.answer, undefined);
  });

  it("a typed address under a location request is a normal message, and the request is consumed", async () => {
    const { fetchImpl } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "location_request", label: "Where should we deliver?" } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [textMsg("m1", "I want a delivery")]);
    await deliver(handler, [textMsg("m2", "12 Main St, Bengaluru")]);
    assert.equal(seen[1]!.message.content, "12 Main St, Bengaluru");
    assert.equal(seen[1]!.message.answer, undefined);
    assert.equal(seen[1]!.message.location, undefined);
  });

  it("a location is never written to the audit events, even when the turn fails", async () => {
    const { fetchImpl } = recordingFetch();
    const events = new ServerEventBus();
    const audits: string[] = [];
    events.on("audit", (payload) => audits.push(JSON.stringify(payload)));
    const runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"] = async () => {
      throw new Error("model exploded");
    };
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events, runTurn, fetchImpl });
    await deliver(handler, [{ id: "m1", from: "155", timestamp: "1", type: "location", location: { latitude: 12.97, longitude: 77.59 } }]);
    assert.ok(audits.length > 0, "the failure was audited");
    assert.equal(audits.some((a) => a.includes("12.97") || a.includes("77.59")), false);
  });

  it("sends a turn's messages in the order the turn produced them", async () => {
    const { fetchImpl, sent } = recordingFetch();
    const runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"] = async (request, emit) => {
      const base = { conversationId: request.conversationId, turnId: request.turnId, turnSequence: 1, timestamp: "t" };
      emit({ ...base, event: { type: "text", content: "first" } });
      emit({ ...base, event: { type: "ui", block: { kind: "options", label: "second", options: [{ label: "A", value: "a" }] } } });
      emit({ ...base, event: { type: "text", content: "third" } });
    };
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [textMsg("m1", "hi")]);
    assert.equal(sent[0]!.text.body, "first");
    assert.equal(sent[1]!.interactive.body.text, "second");
    assert.equal(sent[2]!.text.body, "third");
  });
});

/** A `runTurn` that says one text on turn 0 (so it gets an id from Meta) and records every request. */
function sayingTurns(texts: Record<number, string>): { runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"]; seen: ChatTurnRequest[] } {
  const seen: ChatTurnRequest[] = [];
  const runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"] = async (request, emit) => {
    seen.push(request);
    const text = texts[seen.length - 1];
    if (text) emit({ conversationId: request.conversationId, turnId: request.turnId, turnSequence: 1, timestamp: "t", event: { type: "text", content: text } });
  };
  return { runTurn, seen };
}

describe("createWhatsAppHandler — typing indicator", () => {
  it("shows typing for the visitor's message, before the first reply goes out", async () => {
    const { fetchImpl, sent, typing, log } = recordingFetch();
    const { runTurn } = sayingTurns({ 0: "Hello!" });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [textMsg("wamid.in.1", "hi")]);

    assert.equal(typing.length, 1);
    assert.deepEqual(typing[0], { messaging_product: "whatsapp", status: "read", message_id: "wamid.in.1", typing_indicator: { type: "text" } });
    assert.equal(sent.length, 1);
    // Typing must land first: after our reply it would leave the bubble up for no reason.
    assert.deepEqual(log, ["typing", "send"]);
  });

  it("does not let a failed typing call block the turn", async () => {
    const { fetchImpl, sent } = recordingFetch({ failTyping: true });
    const { runTurn, seen } = sayingTurns({ 0: "Hello!" });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    const res = await deliver(handler, [textMsg("m1", "hi")]);

    assert.equal(res.statusCode, 200);
    assert.equal(seen.length, 1, "the turn still ran");
    assert.equal(sent.length, 1, "and its reply still went out");
  });

  it("shows no typing for a message that is refused without a reply being prepared", async () => {
    const { fetchImpl, sent, typing } = recordingFetch();
    const { runTurn, seen } = sayingTurns({});
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });
    await deliver(handler, [imageMsg("m1")]);

    assert.equal(seen.length, 0);
    assert.equal(typing.length, 0);
    assert.equal(sent.length, 1, "only the polite refusal");
  });
});

describe("createWhatsAppHandler — reply context", () => {
  /** A visitor's text message that swipe-replies to the message with id `quotedId`. */
  const quoting = (id: string, body: string, quotedId: string) => ({ ...textMsg(id, body), context: { from: "phone-id", id: quotedId } });

  it("gives the turn the words of the message the visitor quoted, from our own copy", async () => {
    const { fetchImpl } = recordingFetch();
    const { runTurn, seen } = sayingTurns({ 0: "Your order ships on Tuesday." });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "where is my order?")]);
    assert.equal(seen[0]!.message.replyTo, undefined, "a message that quotes nothing has no replyTo");

    // The fake gave our first message the id "wamid.out.1".
    await deliver(handler, [quoting("m2", "can it be earlier?", "wamid.out.1")]);
    assert.deepEqual(seen[1]!.message.replyTo, { content: "Your order ships on Tuesday." });
    assert.equal(seen[1]!.message.content, "can it be earlier?");
  });

  it("sends no replyTo when the quoted message is not one we know", async () => {
    const { fetchImpl } = recordingFetch();
    const { runTurn, seen } = sayingTurns({});
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [quoting("m1", "this one", "wamid.somebody.else")]);
    assert.equal(seen[0]!.message.replyTo, undefined);
  });

  it("does not take a typed reply as the answer when it quotes an older message", async () => {
    const { fetchImpl } = recordingFetch();
    // Turn 0 says a text (id out.1) and then asks for an email (id out.2).
    const seen: ChatTurnRequest[] = [];
    const runTurn: Parameters<typeof createWhatsAppHandler>[0]["runTurn"] = async (request, emit) => {
      seen.push(request);
      if (seen.length > 1) return;
      const base = { conversationId: request.conversationId, turnId: request.turnId, turnSequence: 1, timestamp: "t" };
      emit({ ...base, event: { type: "text", content: "Our hours are 9 to 5." } });
      emit({ ...base, event: { type: "ui", block: { kind: "text_input", label: "Your email?", inputType: "email" } as never } });
    };
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "hi")]);
    // The visitor swipe-replies to the earlier text, not to the question.
    await deliver(handler, [quoting("m2", "are you open on Sunday?", "wamid.out.1")]);

    assert.equal(seen[1]!.message.answer, undefined, "a reply to an older message is a normal message");
    assert.deepEqual(seen[1]!.message.replyTo, { content: "Our hours are 9 to 5." });
  });

  it("still takes a reply that quotes the question itself as the answer", async () => {
    const { fetchImpl } = recordingFetch();
    const { runTurn, seen } = scriptedTurns({ 0: { kind: "text_input", label: "Your email?", inputType: "email" } });
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "hi")]);
    await deliver(handler, [quoting("m2", "me@example.com", "wamid.out.1")]);

    assert.equal(seen[1]!.message.answer, true);
  });
});

/**
 * A `fetch` stand-in for the Flows tests: it tells the three kinds of Graph API call apart by URL.
 * Flow creation answers with `createResponse` (a clean Flow by default), a Flow delete is noted, and
 * message sends are recorded and answered with an id like Meta does. "Typing" calls are ignored.
 */
function flowFetch(createResponse: { status?: number; body?: unknown } = {}): {
  fetchImpl: typeof fetch;
  created: Array<Record<string, any>>;
  deleted: string[];
  sent: SentBody[];
} {
  const created: Array<Record<string, any>> = [];
  const deleted: string[] = [];
  const sent: SentBody[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const target = String(url);
    if (init?.method === "DELETE") {
      deleted.push(target);
      return new Response('{"success":true}', { status: 200 });
    }
    const body = JSON.parse(init?.body as string) as Record<string, any>;
    if (target.endsWith("/flows")) {
      created.push(body);
      return new Response(JSON.stringify(createResponse.body ?? { id: `flow-${created.length}`, success: true, validation_errors: [] }), { status: createResponse.status ?? 200 });
    }
    if (body.status === "read") return new Response('{"success":true}', { status: 200 });
    sent.push(body as SentBody);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${sent.length}` }] }), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, created, deleted, sent };
}

/** A Flow submission as Meta delivers it: `response_json` is a JSON string. */
const flowReplyMsg = (id: string, answers: Record<string, unknown>) => ({
  id,
  from: "155",
  timestamp: "1",
  type: "interactive",
  interactive: { type: "nfm_reply", nfm_reply: { name: "flow", body: "Sent", response_json: JSON.stringify({ flow_token: "t", ...answers }) } },
});

const bookingForm = {
  kind: "form",
  label: "Book a visit",
  cta: "Book now",
  fields: [
    { key: "email", kind: "text_input", label: "Your email", inputType: "email" },
    { key: "plan", kind: "options", label: "Plan", options: [{ label: "Basic", value: "basic" }, { label: "Pro", value: "pro" }] },
  ],
};

describe("createWhatsAppHandler — forms as WhatsApp Flows", () => {
  const WITH_ACCOUNT: WhatsAppConfig = { ...CONFIG, businessAccountId: "waba-1" };

  it("publishes the form as a Flow once, sends it as a flow message, and reuses it the next time", async () => {
    const { fetchImpl, created, sent } = flowFetch();
    const { runTurn } = scriptedTurns({ 0: bookingForm, 1: bookingForm });
    const handler = createWhatsAppHandler({ whatsapp: WITH_ACCOUNT, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I want to book")]);
    assert.equal(created.length, 1, "one Flow was created");
    assert.equal(created[0]!.publish, true);
    assert.deepEqual(created[0]!.categories, ["OTHER"]);
    const flowJson = JSON.parse(created[0]!.flow_json as string);
    assert.equal(flowJson.screens[0].id, "FORM");

    const message = sent[0]!;
    assert.equal(message.interactive.type, "flow");
    assert.equal(message.interactive.body.text, "Book a visit");
    assert.equal(message.interactive.action.parameters.flow_id, "flow-1");
    assert.equal(message.interactive.action.parameters.flow_cta, "Book now");
    assert.equal(message.interactive.action.parameters.mode, "published");
    assert.deepEqual(message.interactive.action.parameters.flow_action_payload, { screen: "FORM" });

    // The same form again is the same Flow: nothing new is published.
    await deliver(handler, [textMsg("m2", "again")]);
    assert.equal(created.length, 1);
    assert.equal(sent[1]!.interactive.action.parameters.flow_id, "flow-1");
  });

  it("takes a submitted Flow as the answer: structured, marked as an answer, never as text", async () => {
    const { fetchImpl } = flowFetch();
    const { runTurn, seen } = scriptedTurns({ 0: bookingForm });
    const handler = createWhatsAppHandler({ whatsapp: WITH_ACCOUNT, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I want to book")]);
    await deliver(handler, [flowReplyMsg("m2", { email: "me@example.com", plan: "pro" })]);

    assert.deepEqual(seen[1]!.message.form, { email: "me@example.com", plan: "pro" }, "Meta's own flow_token is dropped");
    assert.equal(seen[1]!.message.answer, true);
    assert.equal(seen[1]!.message.content, "");
  });

  it("words typed under a form are a normal message, and a Flow with no form waiting is not an answer", async () => {
    const { fetchImpl } = flowFetch();
    const { runTurn, seen } = scriptedTurns({ 0: bookingForm });
    const handler = createWhatsAppHandler({ whatsapp: WITH_ACCOUNT, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I want to book")]);
    await deliver(handler, [textMsg("m2", "what does Pro include?")]);
    assert.equal(seen[1]!.message.answer, undefined);
    assert.equal(seen[1]!.message.form, undefined);

    // The form was consumed by the typed message, so a late submission is not held to its rules.
    await deliver(handler, [flowReplyMsg("m3", { email: "me@example.com" })]);
    assert.deepEqual(seen[2]!.message.form, { email: "me@example.com" });
    assert.equal(seen[2]!.message.answer, undefined);
  });

  it("sends a form with a flowId as that Flow, without publishing anything or naming a screen", async () => {
    const { fetchImpl, created, sent } = flowFetch();
    const { runTurn } = scriptedTurns({ 0: { kind: "form", label: "Quick survey", flowId: "999" } });
    // No businessAccountId: a Flow built in Meta's builder needs no account id to be sent.
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events: new ServerEventBus(), runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "survey please")]);
    assert.equal(created.length, 0);
    assert.equal(sent[0]!.interactive.action.parameters.flow_id, "999");
    assert.equal(sent[0]!.interactive.action.parameters.flow_cta, "Fill in the form");
    assert.equal("flow_action_payload" in sent[0]!.interactive.action.parameters, false);
  });

  it("falls back to a plain list of questions, and audits why, when there is no businessAccountId", async () => {
    const { fetchImpl, created, sent } = flowFetch();
    const { runTurn } = scriptedTurns({ 0: bookingForm });
    const events = new ServerEventBus();
    const audits: string[] = [];
    events.on("audit", (payload) => audits.push(payload.detail ?? ""));
    const handler = createWhatsAppHandler({ whatsapp: CONFIG, store: new MemoryStore(), events, runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I want to book")]);
    assert.equal(created.length, 0);
    assert.equal(sent[0]!.type, "text");
    assert.match(sent[0]!.text.body, /Book a visit[\s\S]*- Your email[\s\S]*- Plan/);
    assert.ok(audits.some((d) => d.includes("businessAccountId")), "the reason is visible to the developer");
  });

  it("deletes the draft, reports Meta's error and falls back when Meta rejects the Flow JSON", async () => {
    const rejection = {
      id: "flow-bad",
      success: true,
      validation_errors: [{ error: "INVALID_PROPERTY_VALUE", message: "Invalid value found for property 'type'.", pointers: [{ path: "screens[0].layout.children[0].type" }] }],
    };
    const { fetchImpl, deleted, sent } = flowFetch({ body: rejection });
    const { runTurn } = scriptedTurns({ 0: bookingForm });
    const events = new ServerEventBus();
    const audits: string[] = [];
    events.on("audit", (payload) => audits.push(payload.detail ?? ""));
    const handler = createWhatsAppHandler({ whatsapp: WITH_ACCOUNT, store: new MemoryStore(), events, runTurn, fetchImpl });

    await deliver(handler, [textMsg("m1", "I want to book")]);
    assert.equal(deleted.length, 1, "the unusable draft is removed from the account");
    assert.ok(deleted[0]!.endsWith("/flow-bad"));
    assert.equal(sent[0]!.type, "text", "the visitor still gets the questions");
    assert.ok(audits.some((d) => d.includes("Invalid value found for property 'type'.") && d.includes("screens[0].layout.children[0].type")));
  });
});

/** Lets the handler's internal chain of promises (readRawBody -> signature check -> JSON.parse
 *  -> per-message processing) actually run before assertions — `handler(req, res)` fires and
 *  forgets a `void handleRequest(...).catch(...)` internally, so tests can't just `await` the
 *  call itself. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}
