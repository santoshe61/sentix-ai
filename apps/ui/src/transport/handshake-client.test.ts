import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { encodeHandshake, type HandshakeInfo } from "@sentix-ai/protocol";
import { fetchHandshake, FALLBACK_HANDSHAKE_INFO } from "./handshake-client.js";

/** `encodeHandshake` returns a `Uint8Array<ArrayBufferLike>` (its backing buffer type is
 *  generic); `Response`'s `BlobPart`/`BodyInit` types want a concrete `ArrayBuffer` specifically
 *  — this copies out a real one rather than fighting the typed-array generic mismatch. */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

const SAMPLE: HandshakeInfo = {
  version: "1.2.3",
  maxUserInputTokens: 777,
  maxResponseTokens: 512,
  turnBudgetMs: 30_000,
  maxAttachmentRequestBytes: 1024,
  attachmentsEnabled: false,
  moderationEnabled: false,
  topicScopeConfigured: true,
  serverHeldHistory: true,
};

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("fetchHandshake", () => {
  it("decodes a successful response into the real HandshakeInfo", async () => {
    globalThis.fetch = (async () => new Response(toArrayBuffer(encodeHandshake(SAMPLE)), { status: 200 })) as typeof fetch;
    const info = await fetchHandshake("https://api.example.com");
    assert.deepEqual(info, SAMPLE);
  });

  it("falls back to FALLBACK_HANDSHAKE_INFO on a non-2xx response", async () => {
    globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
    const info = await fetchHandshake("https://api.example.com");
    assert.deepEqual(info, FALLBACK_HANDSHAKE_INFO);
  });

  it("falls back to FALLBACK_HANDSHAKE_INFO when the network call itself throws", async () => {
    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    const info = await fetchHandshake("https://api.example.com");
    assert.deepEqual(info, FALLBACK_HANDSHAKE_INFO);
  });

  it("falls back to FALLBACK_HANDSHAKE_INFO when the body doesn't decode (e.g. an older backend with no real handshake route)", async () => {
    globalThis.fetch = (async () => new Response(toArrayBuffer(new Uint8Array([1, 2, 3])), { status: 200 })) as typeof fetch;
    const info = await fetchHandshake("https://api.example.com");
    assert.deepEqual(info, FALLBACK_HANDSHAKE_INFO);
  });

  it("strips a trailing slash from apiUrl before appending /handshake", async () => {
    let requestedUrl = "";
    globalThis.fetch = (async (url: string) => {
      requestedUrl = url;
      return new Response(toArrayBuffer(encodeHandshake(SAMPLE)), { status: 200 });
    }) as typeof fetch;
    await fetchHandshake("https://api.example.com/");
    assert.equal(requestedUrl, "https://api.example.com/handshake");
  });
});
