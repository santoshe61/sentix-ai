import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChatStreamMessage, ChatTurnRequest, HandshakeInfo, RatingRequest, ResumeRequest, ResumeResponse } from "@sentix-ai/protocol";
import { decodeHandshake } from "@sentix-ai/protocol";
import type { AttachmentInput, Store } from "@sentix-ai/types";
import { createMountedHandler, resolveClientIp, type MountedAdapterDeps } from "./mounted-adapter.js";

/** No body needed — `GET /handshake` reads nothing from the request. */
function fakeGetReq(url: string): IncomingMessage {
  const emitter = new EventEmitter() as unknown as IncomingMessage & EventEmitter;
  Object.assign(emitter, { method: "GET", url, headers: {}, destroy: () => {} });
  return emitter;
}

/** Captures whatever `writeHead`/`end` are called with — headers included, and `end`'s chunk
 *  kept as a raw `Buffer` (not coerced to string) since the handshake response is binary.
 *  `createMountedHandler`'s returned `RequestListener` fires its async work off without
 *  returning the promise (`void handleRequest(...).catch(...)`), so a test can't just `await
 *  handler(req, res)` — `ended` resolves once `.end()` is actually called, giving the test
 *  something real to await instead. */
function fakeRes(): ServerResponse & { statusCode?: number; headers?: Record<string, unknown>; body?: Buffer; ended: Promise<void> } {
  let resolveEnded!: () => void;
  const ended = new Promise<void>((resolve) => (resolveEnded = resolve));
  const res = {
    headersSent: false,
    writableEnded: false,
    statusCode: undefined as number | undefined,
    headers: undefined as Record<string, unknown> | undefined,
    body: undefined as Buffer | undefined,
    ended,
    setHeader() {},
    writeHead(status: number, headers?: Record<string, unknown>) {
      this.statusCode = status;
      this.headers = headers;
      this.headersSent = true;
      return this;
    },
    end(chunk?: Buffer | string) {
      if (chunk !== undefined) this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      this.writableEnded = true;
      resolveEnded();
      return this;
    },
  };
  return res as unknown as ServerResponse & { statusCode?: number; headers?: Record<string, unknown>; body?: Buffer; ended: Promise<void> };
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

const SAMPLE_HANDSHAKE: HandshakeInfo = {
  version: "1.2.3",
  maxUserInputTokens: 2000,
  maxResponseTokens: 1024,
  turnBudgetMs: 60_000,
  maxAttachmentRequestBytes: 25 * 1024 * 1024,
  attachmentsEnabled: true,
  moderationEnabled: true,
  topicScopeConfigured: false,
  serverHeldHistory: false,
};

function fakeDeps(overrides: Partial<MountedAdapterDeps<unknown>> = {}): MountedAdapterDeps<unknown> {
  return {
    store: new MemoryStore(),
    runTurn: async (_request: ChatTurnRequest, _emit: (m: ChatStreamMessage) => void, _signal: AbortSignal, _files?: Map<string, AttachmentInput>) => {},
    handleResume: async (_r: ResumeRequest): Promise<ResumeResponse> => ({ state: "expired" }),
    handleRating: async (_s: RatingRequest) => {},
    wrapEmitForResume: (_conversationId: string, emitMessage: (m: ChatStreamMessage) => void) => emitMessage,
    getHandshakeInfo: () => SAMPLE_HANDSHAKE,
    ...overrides,
  };
}

describe("createMountedHandler — GET /handshake", () => {
  it("responds 200, application/octet-stream, decoding back to what getHandshakeInfo returned", async () => {
    const handler = createMountedHandler(fakeDeps());
    const req = fakeGetReq("/handshake");
    const res = fakeRes();

    handler(req, res);
    await res.ended;

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers?.["Content-Type"], "application/octet-stream");
    assert.ok(res.body && res.body.length > 0);
    assert.deepEqual(decodeHandshake(res.body!), SAMPLE_HANDSHAKE);
  });

  it("reflects whatever getHandshakeInfo currently returns, not a cached value", async () => {
    let current = SAMPLE_HANDSHAKE;
    const handler = createMountedHandler(fakeDeps({ getHandshakeInfo: () => current }));

    const first = fakeRes();
    handler(fakeGetReq("/handshake"), first);
    await first.ended;
    assert.equal(decodeHandshake(first.body!).maxUserInputTokens, 2000);

    current = { ...SAMPLE_HANDSHAKE, maxUserInputTokens: 500 };
    const second = fakeRes();
    handler(fakeGetReq("/handshake"), second);
    await second.ended;
    assert.equal(decodeHandshake(second.body!).maxUserInputTokens, 500);
  });
});

/** A request with chosen method, url and headers, for the origin and client-address tests. */
function fakeReq(method: string, url: string, headers: Record<string, string> = {}, remoteAddress = "10.0.0.1"): IncomingMessage {
  const emitter = new EventEmitter() as unknown as IncomingMessage & EventEmitter;
  Object.assign(emitter, { method, url, headers, socket: { remoteAddress }, destroy: () => {} });
  return emitter;
}

describe("createMountedHandler — origin check (B8)", () => {
  const security = { allowedOrigins: ["https://app.example.com"] };

  it("answers a same-origin GET /handshake that carries no Origin header, even with an allowedOrigins list", async () => {
    const handler = createMountedHandler(fakeDeps({ security }));
    const res = fakeRes();
    handler(fakeReq("GET", "/handshake"), res);
    await res.ended;
    assert.equal(res.statusCode, 200);
  });

  it("still refuses GET /handshake from an origin that is not on the list", async () => {
    const handler = createMountedHandler(fakeDeps({ security }));
    const res = fakeRes();
    handler(fakeReq("GET", "/handshake", { origin: "https://evil.example.com" }), res);
    await res.ended;
    assert.equal(res.statusCode, 403);
  });

  it("still refuses other routes that carry no Origin header", async () => {
    const handler = createMountedHandler(fakeDeps({ security }));
    const res = fakeRes();
    handler(fakeReq("POST", "/chat"), res);
    await res.ended;
    assert.equal(res.statusCode, 403);
  });
});

describe("resolveClientIp (S6)", () => {
  it("uses the socket address when no trusted proxy is configured, ignoring X-Forwarded-For", () => {
    const req = fakeReq("GET", "/", { "x-forwarded-for": "1.2.3.4" }, "10.0.0.1");
    assert.equal(resolveClientIp(req, undefined), "10.0.0.1");
  });

  it("with one trusted proxy, takes the rightmost X-Forwarded-For entry and ignores forged ones on the left", () => {
    const req = fakeReq("GET", "/", { "x-forwarded-for": "6.6.6.6, 203.0.113.9" });
    assert.equal(resolveClientIp(req, 1), "203.0.113.9");
  });

  it("with two trusted proxies, counts two entries from the right", () => {
    const req = fakeReq("GET", "/", { "x-forwarded-for": "6.6.6.6, 203.0.113.9, 10.1.1.1" });
    assert.equal(resolveClientIp(req, 2), "203.0.113.9");
  });

  it("falls back to the socket address when the header is missing or shorter than the hop count", () => {
    assert.equal(resolveClientIp(fakeReq("GET", "/"), 1), "10.0.0.1");
    assert.equal(resolveClientIp(fakeReq("GET", "/", { "x-forwarded-for": "203.0.113.9" }), 2), "10.0.0.1");
  });

  it("ignores a nonsensical hop count", () => {
    const req = fakeReq("GET", "/", { "x-forwarded-for": "203.0.113.9" });
    assert.equal(resolveClientIp(req, 0), "10.0.0.1");
    assert.equal(resolveClientIp(req, 1.5), "10.0.0.1");
  });

  it("a function decides, and its undefined answer or a throw falls back to the socket address", () => {
    const req = fakeReq("GET", "/", { "cf-connecting-ip": "198.51.100.7" });
    assert.equal(resolveClientIp(req, (r) => r.headers["cf-connecting-ip"] as string), "198.51.100.7");
    assert.equal(resolveClientIp(req, () => undefined), "10.0.0.1");
    assert.equal(
      resolveClientIp(req, () => {
        throw new Error("boom");
      }),
      "10.0.0.1",
    );
  });

  it("the per-IP limit then counts visitors behind a proxy separately", async () => {
    const handler = createMountedHandler(
      fakeDeps({ security: { allowedOrigins: "*", trustedProxy: 1 }, perIpRateLimit: { limit: 1, windowSeconds: 60 } }),
    );
    const statusFor = async (clientIp: string): Promise<number | undefined> => {
      const res = fakeRes();
      handler(fakeReq("GET", "/handshake", { "x-forwarded-for": clientIp }), res);
      await res.ended;
      return res.statusCode;
    };
    assert.equal(await statusFor("203.0.113.1"), 200);
    assert.equal(await statusFor("203.0.113.2"), 200); // a different visitor behind the same proxy
    assert.equal(await statusFor("203.0.113.1"), 429); // the first visitor's second request
  });
});

describe("createMountedHandler — POST /chat/:turnId/cancel (B7)", () => {
  /** Starts a real HTTP server around the handler, so the test goes through real requests. */
  async function withServer(
    overrides: Partial<MountedAdapterDeps<unknown>>,
    body: (baseUrl: string) => Promise<void>,
  ): Promise<void> {
    const { createServer } = await import("node:http");
    const server = createServer(createMountedHandler(fakeDeps(overrides)));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    try {
      await body(baseUrl);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  const post = (url: string, payload: unknown): Promise<Response> =>
    fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });

  const turnBody = (turnId: string) => ({ conversationId: "c1", turnId, message: { content: "hi", source: "user" } });

  it("aborts a running turn, and a plain disconnect does not", async () => {
    let signal: AbortSignal | undefined;
    let started!: () => void;
    const hasStarted = new Promise<void>((resolve) => (started = resolve));
    let finish!: () => void;
    const mayFinish = new Promise<void>((resolve) => (finish = resolve));

    await withServer(
      {
        runTurn: async (_request, _emit, turnSignal) => {
          signal = turnSignal;
          started();
          await mayFinish;
        },
      },
      async (baseUrl) => {
        const chat = post(`${baseUrl}/chat`, turnBody("t-cancel")).catch(() => undefined);
        await hasStarted;
        assert.equal(signal?.aborted, false);

        const cancel = await post(`${baseUrl}/chat/t-cancel/cancel`, {});
        assert.equal(cancel.status, 204);
        assert.equal(signal?.aborted, true);

        finish();
        await chat;
      },
    );
  });

  it("answers 204 for a turn that is unknown or already finished, and aborts nothing", async () => {
    await withServer({}, async (baseUrl) => {
      assert.equal((await post(`${baseUrl}/chat/never-ran/cancel`, {})).status, 204);
      await (await post(`${baseUrl}/chat`, turnBody("t-done"))).text();
      assert.equal((await post(`${baseUrl}/chat/t-done/cancel`, {})).status, 204);
    });
  });

  it("does not abort when authorizeCancel refuses the caller, and still answers 204", async () => {
    let signal: AbortSignal | undefined;
    let started!: () => void;
    const hasStarted = new Promise<void>((resolve) => (started = resolve));
    let finish!: () => void;
    const mayFinish = new Promise<void>((resolve) => (finish = resolve));
    const seen: Array<[string, unknown]> = [];

    await withServer(
      {
        runTurn: async (_request, _emit, turnSignal) => {
          signal = turnSignal;
          started();
          await mayFinish;
        },
        authorizeCancel: async (conversationId, token) => {
          seen.push([conversationId, token]);
          return token === "owner";
        },
      },
      async (baseUrl) => {
        const chat = post(`${baseUrl}/chat`, turnBody("t-owned")).catch(() => undefined);
        await hasStarted;

        assert.equal((await post(`${baseUrl}/chat/t-owned/cancel`, { token: "stranger" })).status, 204);
        assert.equal(signal?.aborted, false);

        assert.equal((await post(`${baseUrl}/chat/t-owned/cancel`, { token: "owner" })).status, 204);
        assert.equal(signal?.aborted, true);
        assert.deepEqual(seen, [["c1", "stranger"], ["c1", "owner"]]);

        finish();
        await chat;
      },
    );
  });
});
