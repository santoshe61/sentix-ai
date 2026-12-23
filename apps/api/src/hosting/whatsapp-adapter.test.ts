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

/** Lets the handler's internal chain of promises (readRawBody -> signature check -> JSON.parse
 *  -> per-message processing) actually run before assertions — `handler(req, res)` fires and
 *  forgets a `void handleRequest(...).catch(...)` internally, so tests can't just `await` the
 *  call itself. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}
