import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeHandshake, type ChatEvent, type ChatStreamMessage, type OptionsBlock } from "@sentix-ai/protocol";
import type { GuidedFile, GuidedFlow, GuidedStepEventPayload, Store, TurnDoneEventPayload } from "@sentix-ai/types";
import { GuidedFlowError, createSentixGuidedServer } from "./guided-server.js";

interface TestUser {
  id: string;
}

/** In-memory `Store` so the tests never touch the bundled sqlite file. */
class MemoryStore implements Store {
  readonly map = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    return this.map.get(key);
  }
  async set(key: string, value: unknown): Promise<void> {
    this.map.set(key, value);
  }
  async incr(key: string): Promise<number> {
    const next = ((this.map.get(key) as number | undefined) ?? 0) + 1;
    this.map.set(key, next);
    return next;
  }
  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }
}

const filesSeen: GuidedFile[][] = [];

const flow: GuidedFlow<TestUser> = {
  start: "start",
  onUnmatched: "start",
  authRequired: { text: "Please log in first.", linkLabel: "Log in", linkUrl: "https://example.com/login" },
  nodes: {
    start: {
      kind: "message",
      text: "How can I help?",
      options: [
        { label: "Billing", value: "billing", description: "Invoices", next: "billing" },
        { label: "My account", value: "account", next: "account" },
        { label: "Send photos", value: "photos", next: "photos" },
      ],
    },
    billing: { kind: "end", text: "Billing info." },
    account: { kind: "message", text: "Your account", requiresAuth: true, options: [{ label: "Home", value: "home", next: "start" }] },
    photos: {
      kind: "attach",
      prompt: "Send a photo",
      accept: "image",
      onFiles: async (_ctx, files) => {
        filesSeen.push(files);
        return { messages: [`Got ${files[0].filename}`], next: "billing" };
      },
    },
  },
};

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

let server: Server;
let baseUrl: string;
let guided: ReturnType<typeof createSentixGuidedServer>;
const store = new MemoryStore();
const stepEvents: GuidedStepEventPayload[] = [];
const doneEvents: TurnDoneEventPayload[] = [];

before(async () => {
  guided = createSentixGuidedServer<TestUser>({
    flow,
    store,
    security: { allowedOrigins: "*" },
    gateway: { rateLimits: { perSession: { limit: 50, windowSeconds: 60 } } },
    verifyAuth: async (token) => {
      if (token === "good") return { id: "u1" };
      if (token === "other") return { id: "u2" };
      if (token === "boom") throw new Error("auth backend secret=hunter2 is down");
      return null; // anonymous
    },
  });
  guided.on("guidedStep", (payload) => stepEvents.push(payload));
  guided.on("turnDone", (payload) => doneEvents.push(payload));
  server = createServer(guided.handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let counter = 0;
const nextTurnId = (): string => `turn-${++counter}`;

/** Parses the `data: <json>\n\n` frames of a streamed turn response. */
function parseFrames(body: string): ChatStreamMessage[] {
  return body
    .split("\n\n")
    .filter((frame) => frame.startsWith("data: "))
    .map((frame) => JSON.parse(frame.slice("data: ".length)) as ChatStreamMessage);
}

async function turn(
  conversationId: string,
  message: { content?: string; selection?: { value: string } },
  extra: { token?: unknown } = {},
): Promise<ChatEvent[]> {
  const response = await fetch(`${baseUrl}/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      conversationId,
      turnId: nextTurnId(),
      message: { content: message.content ?? "", source: "user", ...(message.selection ? { selection: message.selection } : {}) },
      ...extra,
    }),
  });
  assert.equal(response.status, 200);
  return parseFrames(await response.text()).map((m) => m.event);
}

const texts = (events: ChatEvent[]): string[] => events.flatMap((e) => (e.type === "text" ? [e.content] : []));
const options = (events: ChatEvent[]): OptionsBlock | undefined => {
  for (const e of events) if (e.type === "ui" && e.block.kind === "options") return e.block as OptionsBlock;
  return undefined;
};

describe("createSentixGuidedServer — turns over real HTTP", () => {
  it("answers the start request with the start menu, numbered and timestamped, ending in done", async () => {
    const response = await fetch(`${baseUrl}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "c-start", turnId: nextTurnId(), message: { content: "", source: "programmatic", selection: { value: "__start__" } } }),
    });
    const messages = parseFrames(await response.text());
    assert.deepEqual(texts(messages.map((m) => m.event)), ["How can I help?"]);
    assert.equal(options(messages.map((m) => m.event))?.options[0].description, "Invoices");
    assert.equal(messages[messages.length - 1].event.type, "done");
    assert.equal(messages[0].conversationId, "c-start");
    assert.equal(typeof messages[0].turnSequence, "number");
    assert.ok(!Number.isNaN(Date.parse(messages[0].timestamp)));
  });

  it("routes a tapped option by value, a typed label, and free text; shows the fallback for the rest", async () => {
    const id = "c-routing";
    await turn(id, { selection: { value: "__start__" } });
    assert.deepEqual(texts(await turn(id, { content: "Billing", selection: { value: "billing" } })), ["Billing info."]);
    assert.deepEqual(texts(await turn(id, { content: "menu" })), ["How can I help?"]);
    assert.deepEqual(texts(await turn(id, { content: "billing" })), ["Billing info."]);
    const unmatched = await turn(id, { content: "what is the weather" });
    assert.match(texts(unmatched)[0], /couldn't get that/);
    assert.equal(options(unmatched)?.options.length, 3);
  });

  it("shows the login link to anonymous users and lets a verified user in", async () => {
    const anonymous = await turn("c-auth-anon", { selection: { value: "account" } });
    assert.deepEqual(texts(anonymous), ["Please log in first."]);
    assert.ok(anonymous.some((e) => e.type === "ui" && e.block.kind === "link_button"));

    // An unknown token is just an anonymous visitor, never an error.
    const badToken = await turn("c-auth-bad", { selection: { value: "account" } }, { token: "nonsense" });
    assert.deepEqual(texts(badToken), ["Please log in first."]);

    const loggedIn = await turn("c-auth-in", { selection: { value: "account" } }, { token: "good" });
    assert.deepEqual(texts(loggedIn), ["Your account"]);
  });

  it("tells the page it is signed out when a presented token is not accepted, and stays quiet for anonymous or valid callers", async () => {
    const rejected = await turn("c-rejected", { content: "" }, { token: "expired-token" });
    assert.deepEqual(rejected.filter((e) => e.type === "signal"), [{ type: "signal", name: "sentix.auth", payload: { isAuth: false } }]);
    const valid = await turn("c-valid-token", { content: "" }, { token: "good" });
    assert.ok(!valid.some((e) => e.type === "signal"));
    for (const anonymous of [{}, { token: null }, { token: "" }]) {
      const events = await turn(`c-anon-${nextTurnId()}`, { content: "" }, anonymous);
      assert.ok(!events.some((e) => e.type === "signal"), JSON.stringify(anonymous));
    }
  });

  it("does not leak the text of a verifyAuth failure", async () => {
    const events = await turn("c-auth-boom", { content: "hi" }, { token: "boom" }).catch(() => []);
    const everything = JSON.stringify(events);
    assert.ok(!everything.includes("hunter2"));
    assert.ok(events.some((e) => e.type === "error"));
    assert.equal(events[events.length - 1]?.type, "done");
  });

  it("rejects a malformed selection and an over-long message with typed errors", async () => {
    const badSelection = await fetch(`${baseUrl}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "c-bad", turnId: nextTurnId(), message: { content: "x", source: "user", selection: { value: 42 } } }),
    });
    const frames = parseFrames(await badSelection.text()).map((m) => m.event);
    assert.equal(frames[0].type === "error" && frames[0].error.code, "invalid_selection");
    assert.equal(frames[frames.length - 1].type, "done");

    const long = await turn("c-long", { content: "word ".repeat(1500) });
    assert.equal(long[0].type === "error" && long[0].error.code, "input_too_long");
  });

  it("accepts a multi-select array as selection.value but rejects arrays that are too big or hold non-strings", async () => {
    const send = async (value: unknown): Promise<ChatEvent[]> => {
      const response = await fetch(`${baseUrl}/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: `c-arr-${nextTurnId()}`, turnId: nextTurnId(), message: { content: "x", source: "user", selection: { value } } }),
      });
      return parseFrames(await response.text()).map((m) => m.event);
    };
    const code = (frames: ChatEvent[]): string | false => frames[0].type === "error" && frames[0].error.code;

    // A well-formed array reaches the engine (which then reads it as an unknown pick, no error).
    assert.notEqual(code(await send(["a", "b"])), "invalid_selection");
    assert.equal(code(await send(["a", 7])), "invalid_selection");
    assert.equal(code(await send(Array.from({ length: 101 }, (_, i) => `v${i}`))), "invalid_selection");
    assert.equal(code(await send(["x".repeat(201)])), "invalid_selection");
  });
});

describe("createSentixGuidedServer — files", () => {
  async function sendFiles(conversationId: string, parts: Array<{ name: string; bytes: Uint8Array; filename?: string }>, announce: string[]): Promise<ChatEvent[]> {
    const form = new FormData();
    form.set(
      "request",
      JSON.stringify({
        conversationId,
        turnId: nextTurnId(),
        message: { content: "", source: "user" },
        attachments: announce.map((id) => ({ id, filename: `${id}.png`, mimeType: "image/png", size: PNG_BYTES.length })),
      }),
    );
    for (const part of parts) form.append(part.name, new Blob([part.bytes], { type: "image/png" }), part.filename ?? `${part.name}.png`);
    const response = await fetch(`${baseUrl}/chat`, { method: "POST", body: form });
    assert.equal(response.status, 200);
    return parseFrames(await response.text()).map((m) => m.event);
  }

  it("hands the verified file of an attach node to onFiles", async () => {
    const id = "c-files";
    await turn(id, { selection: { value: "photos" } });
    const events = await sendFiles(id, [{ name: "f1", bytes: PNG_BYTES }], ["f1"]);
    assert.deepEqual(texts(events), ["Got f1.png", "Billing info."]);
    const received = filesSeen[filesSeen.length - 1][0];
    assert.equal(received.mimeType, "image/png");
    assert.deepEqual([...received.data], [...PNG_BYTES]);
  });

  it("refuses a file part that the request metadata did not announce", async () => {
    const id = "c-files-extra";
    await turn(id, { selection: { value: "photos" } });
    const before = filesSeen.length;
    const events = await sendFiles(id, [{ name: "f1", bytes: PNG_BYTES }, { name: "sneaky", bytes: PNG_BYTES }], ["f1"]);
    assert.equal(events[0].type === "error" && events[0].error.code, "unexpected_file_part");
    assert.equal(filesSeen.length, before);
  });

  it("refuses a file whose real content does not match its declared type", async () => {
    const id = "c-files-fake";
    await turn(id, { selection: { value: "photos" } });
    const fake = new Uint8Array(PNG_BYTES.length).fill(7);
    const events = await sendFiles(id, [{ name: "f1", bytes: fake }], ["f1"]);
    assert.equal(events[0].type === "error" && events[0].error.code, "attachment_verification_failed");
  });
});

describe("createSentixGuidedServer — resume, ratings, handshake, events", () => {
  it("resume replays an anonymous conversation's turn, and refuses another user for a bound one", async () => {
    // Anonymous conversation: anyone holding the turn id may resume it.
    const anonTurnId = nextTurnId();
    await fetch(`${baseUrl}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "c-resume-anon", turnId: anonTurnId, message: { content: "", source: "user", selection: { value: "__start__" } } }),
    }).then((r) => r.text());
    await new Promise((resolve) => setTimeout(resolve, 30)); // resume recording is fire-and-forget
    const anon = await fetch(`${baseUrl}/chat/${anonTurnId}/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const anonBody = (await anon.json()) as { state: string; events?: unknown[] };
    assert.equal(anonBody.state, "completed");
    assert.ok((anonBody.events?.length ?? 0) > 0);

    // A conversation bound to user u1.
    const boundTurnId = nextTurnId();
    await fetch(`${baseUrl}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "c-resume-bound", turnId: boundTurnId, token: "good", message: { content: "", source: "user", selection: { value: "__start__" } } }),
    }).then((r) => r.text());
    await new Promise((resolve) => setTimeout(resolve, 30));
    const resume = async (token: unknown): Promise<string> => {
      const response = await fetch(`${baseUrl}/chat/${boundTurnId}/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
      return ((await response.json()) as { state: string }).state;
    };
    assert.equal(await resume("good"), "completed");
    assert.equal(await resume("other"), "expired"); // a different verified user
    assert.equal(await resume(undefined), "expired"); // anonymous
  });

  it("refuses a different user (or an anonymous caller) on a conversation bound to someone else", async () => {
    const id = "c-bound";
    await turn(id, { selection: { value: "__start__" } }, { token: "good" });
    const other = await turn(id, { content: "billing" }, { token: "other" });
    assert.equal(other[0].type === "error" && other[0].error.category, "authz");
    const anonymous = await turn(id, { content: "billing" });
    assert.equal(anonymous[0].type, "error");
    assert.deepEqual(texts(await turn(id, { content: "billing" }, { token: "good" })), ["Billing info."]);
  });

  it("accepts a rating for a conversation that exists and fires the rating event", async () => {
    const seen: unknown[] = [];
    guided.on("rating", (payload) => seen.push(payload));
    await turn("c-rating", { selection: { value: "__start__" } });
    const response = await fetch(`${baseUrl}/chat/rating`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "c-rating", score: 5 }),
    });
    assert.equal(response.status, 204);
    assert.equal(seen.length, 1);
  });

  it("S5: refuses a malformed rating, a rating for an unknown conversation, and someone else's conversation", async () => {
    const rate = (body: unknown) =>
      fetch(`${baseUrl}/chat/rating`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    assert.equal((await rate({ conversationId: "c-rating", score: "banana" })).status, 400);
    assert.equal((await rate({ conversationId: "c-rating", score: 9 })).status, 400);
    assert.equal((await rate("just a string")).status, 400);
    assert.equal((await rate({ conversationId: "never-existed", score: 4 })).status, 400);

    // A conversation bound to user "good": the owner's token is required.
    await turn("c-rating-bound", { selection: { value: "__start__" } }, { token: "good" });
    assert.equal((await rate({ conversationId: "c-rating-bound", score: 4 })).status, 403);
    assert.equal((await rate({ conversationId: "c-rating-bound", score: 4, token: "other" })).status, 403);
    assert.equal((await rate({ conversationId: "c-rating-bound", score: 4, token: "good" })).status, 204);
  });

  it("serves a handshake that reports attachments as enabled and no moderation", async () => {
    const response = await fetch(`${baseUrl}/handshake`);
    const info = decodeHandshake(new Uint8Array(await response.arrayBuffer()));
    assert.equal(info.attachmentsEnabled, true);
    assert.equal(info.moderationEnabled, false);
    assert.equal(info.serverHeldHistory, false);
  });

  it("fires guidedStep and turnDone for turns", async () => {
    const before = stepEvents.length;
    await turn("c-events", { selection: { value: "__start__" } });
    await turn("c-events", { content: "billing" });
    assert.ok(stepEvents.length >= before + 2);
    const last = stepEvents[stepEvents.length - 1];
    assert.equal(last.conversationId, "c-events");
    assert.equal(last.matchedBy, "label");
    assert.equal(doneEvents[doneEvents.length - 1].outcome, "success");
  });
});

describe("createSentixGuidedServer — limits and origin", () => {
  it("applies the per-session rate limit with a retryable error", async () => {
    const limited = createSentixGuidedServer<TestUser>({
      flow,
      store: new MemoryStore(),
      security: { allowedOrigins: "*" },
      gateway: { rateLimits: { perSession: { limit: 2, windowSeconds: 60 } } },
    });
    const limitedServer = createServer(limited.handler);
    await new Promise<void>((resolve) => limitedServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(limitedServer.address() as AddressInfo).port}`;
    try {
      const post = async (): Promise<ChatEvent[]> => {
        const response = await fetch(`${url}/chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ conversationId: "c-limit", turnId: nextTurnId(), message: { content: "billing", source: "user" } }),
        });
        return parseFrames(await response.text()).map((m) => m.event);
      };
      await post();
      await post();
      const third = await post();
      assert.equal(third[0].type === "error" && third[0].error.category, "rate_limit");
      assert.equal(third[0].type === "error" && third[0].error.retryable, true);
    } finally {
      await new Promise<void>((resolve) => limitedServer.close(() => resolve()));
    }
  });

  it("applies the per-IP limit at the HTTP layer", async () => {
    const limited = createSentixGuidedServer<TestUser>({
      flow,
      store: new MemoryStore(),
      security: { allowedOrigins: "*" },
      gateway: { rateLimits: { perIp: { limit: 1, windowSeconds: 60 } } },
    });
    const limitedServer = createServer(limited.handler);
    await new Promise<void>((resolve) => limitedServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(limitedServer.address() as AddressInfo).port}`;
    try {
      assert.equal((await fetch(`${url}/handshake`)).status, 200);
      assert.equal((await fetch(`${url}/handshake`)).status, 429);
    } finally {
      await new Promise<void>((resolve) => limitedServer.close(() => resolve()));
    }
  });

  it("checks the Origin header against allowedOrigins", async () => {
    const strict = createSentixGuidedServer<TestUser>({ flow, store: new MemoryStore(), security: { allowedOrigins: ["https://app.example.com"] } });
    const strictServer = createServer(strict.handler);
    await new Promise<void>((resolve) => strictServer.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(strictServer.address() as AddressInfo).port}`;
    const body = JSON.stringify({ conversationId: "c-origin", turnId: nextTurnId(), message: { content: "billing", source: "user" } });
    try {
      const evil = await fetch(`${url}/chat`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example.com" }, body });
      assert.equal(evil.status, 403);
      const fine = await fetch(`${url}/chat`, { method: "POST", headers: { "content-type": "application/json", origin: "https://app.example.com" }, body });
      assert.equal(fine.status, 200);
      await fine.text();
    } finally {
      await new Promise<void>((resolve) => strictServer.close(() => resolve()));
    }
  });
});

describe("createSentixGuidedServer — startup validation", () => {
  it("throws one GuidedFlowError listing every problem in a broken flow", () => {
    const broken = { start: "nope", onUnmatched: "nada", nodes: { a: { kind: "handoff" as const } } } as unknown as GuidedFlow;
    assert.throws(
      () => createSentixGuidedServer({ flow: broken, store: new MemoryStore(), security: { allowedOrigins: "*" } }),
      (error: unknown) => error instanceof GuidedFlowError && error.problems.length >= 3,
    );
  });
});
