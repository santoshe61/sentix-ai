import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { ChatStreamMessage, ChatTurnRequest } from "@sentix-ai/protocol";
import { FetchTransport } from "./fetch-transport.js";

/**
 * Covers `FetchTransport`'s two responsibilities directly, without a real network call: parsing
 * `web-channel.ts`'s `data: <json>\n\n` framing back into `ChatStreamMessage`s (including a frame
 * split across two `read()` chunks, the exact case a hand-rolled buffer is easiest to get wrong),
 * and synthesizing an `error`+`done` pair for a non-2xx response, matching the same terminal-event
 * contract a successful streamed turn always ends with.
 */

const request: ChatTurnRequest = {
  conversationId: "conv-1",
  turnId: "turn-1",
  message: { content: "hi", source: "user" },
};

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(response: Response): void {
  globalThis.fetch = (async () => response) as typeof fetch;
}

function sseBody(...chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("FetchTransport", () => {
  it("parses multiple frames delivered in a single chunk, in order", async () => {
    const frame1 = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "text", content: "hello" } })}\n\n`;
    const frame2 = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 1, timestamp: "t", event: { type: "done", turnId: "turn-1" } })}\n\n`;
    stubFetch(new Response(sseBody(frame1 + frame2), { status: 200 }));

    const received: ChatStreamMessage[] = [];
    await new FetchTransport("https://api.example.com").sendTurn(request, (m) => received.push(m), new AbortController().signal);

    assert.equal(received.length, 2);
    assert.equal(received[0].event.type, "text");
    assert.equal(received[1].event.type, "done");
  });

  it("reassembles a single frame split across multiple read() chunks", async () => {
    const full = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "text", content: "hello world" } })}\n\n`;
    const doneFrame = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 1, timestamp: "t", event: { type: "done", turnId: "turn-1" } })}\n\n`;
    const splitPoint = Math.floor(full.length / 2);
    // The `done` frame is folded into the second chunk (not its own chunk) so this stream still
    // ends in `done` — required so `sendTurn` completes on the first call instead of falling
    // into the resume-fallback path this test isn't about (see "resume fallback" below).
    stubFetch(new Response(sseBody(full.slice(0, splitPoint), full.slice(splitPoint) + doneFrame), { status: 200 }));

    const received: ChatStreamMessage[] = [];
    await new FetchTransport("https://api.example.com").sendTurn(request, (m) => received.push(m), new AbortController().signal);

    assert.equal(received.length, 2);
    assert.deepEqual(received[0].event, { type: "text", content: "hello world" });
    assert.equal(received[1].event.type, "done");
  });

  it("drops a malformed frame without throwing or losing the frames around it", async () => {
    const good1 = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "status", label: "Thinking…" } })}\n\n`;
    const bad = "data: {not json\n\n";
    const good2 = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 1, timestamp: "t", event: { type: "done", turnId: "turn-1" } })}\n\n`;
    stubFetch(new Response(sseBody(good1 + bad + good2), { status: 200 }));

    const received: ChatStreamMessage[] = [];
    await new FetchTransport("https://api.example.com").sendTurn(request, (m) => received.push(m), new AbortController().signal);

    assert.equal(received.length, 2);
    assert.equal(received[0].event.type, "status");
    assert.equal(received[1].event.type, "done");
  });

  it("synthesizes an error+done pair from a non-2xx response's { error } JSON body", async () => {
    const chatError = { category: "authz" as const, code: "origin_not_allowed", message: "Origin not allowed", retryable: false };
    stubFetch(new Response(JSON.stringify({ error: chatError }), { status: 403 }));

    const received: ChatStreamMessage[] = [];
    await new FetchTransport("https://api.example.com").sendTurn(request, (m) => received.push(m), new AbortController().signal);

    assert.equal(received.length, 2);
    assert.deepEqual(received[0].event, { type: "error", error: chatError });
    assert.deepEqual(received[1].event, { type: "done", turnId: "turn-1" });
  });

  it("falls back to a generic error for a non-2xx response with a non-JSON body", async () => {
    stubFetch(new Response("<html>502 Bad Gateway</html>", { status: 502 }));

    const received: ChatStreamMessage[] = [];
    await new FetchTransport("https://api.example.com").sendTurn(request, (m) => received.push(m), new AbortController().signal);

    assert.equal(received.length, 2);
    assert.equal(received[0].event.type, "error");
    assert.equal(received[1].event.type, "done");
    if (received[0].event.type === "error") {
      assert.equal(received[0].event.error.retryable, true); // 5xx defaults to retryable
    }
  });

  it("strips a trailing slash from apiUrl before appending /chat", async () => {
    let requestedUrl: string | undefined;
    const doneFrame = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "done", turnId: "turn-1" } })}\n\n`;
    globalThis.fetch = (async (url: string) => {
      requestedUrl = url;
      // A stream that ends in `done` completes cleanly on the first call — this test only
      // cares about the URL construction, not resume, so it must never trigger a resume poll
      // (see the "resumes" tests below for that).
      return new Response(sseBody(doneFrame), { status: 200 });
    }) as typeof fetch;

    await new FetchTransport("https://api.example.com/").sendTurn(request, () => {}, new AbortController().signal);

    assert.equal(requestedUrl, "https://api.example.com/chat");
  });

  it("cancelTurn posts the token to /chat/:turnId/cancel, and swallows a network failure (B7)", async () => {
    const seen: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    }) as typeof fetch;

    await new FetchTransport("https://api.example.com/").cancelTurn("turn 1", "tok");
    assert.deepEqual(seen, [{ url: "https://api.example.com/chat/turn%201/cancel", body: { token: "tok" } }]);

    globalThis.fetch = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    await new FetchTransport("https://api.example.com").cancelTurn("turn-2", undefined);
  });

  it("sends a plain JSON body (no FormData) when attachmentFiles is absent or empty", async () => {
    const bodies: unknown[] = [];
    const doneFrame = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "done", turnId: "turn-1" } })}\n\n`;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(init?.body);
      return new Response(sseBody(doneFrame), { status: 200 });
    }) as typeof fetch;

    await new FetchTransport("https://api.example.com").sendTurn(request, () => {}, new AbortController().signal);
    await new FetchTransport("https://api.example.com").sendTurn(request, () => {}, new AbortController().signal, new Map());

    assert.equal(typeof bodies[0], "string");
    assert.equal(typeof bodies[1], "string");
  });

  it("sends a multipart FormData body, keyed by attachment id, when attachmentFiles is present", async () => {
    let capturedInit: RequestInit | undefined;
    const doneFrame = `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "done", turnId: "turn-1" } })}\n\n`;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      capturedInit = init;
      return new Response(sseBody(doneFrame), { status: 200 });
    }) as typeof fetch;

    const requestWithAttachments: ChatTurnRequest = {
      ...request,
      attachments: [{ id: "a1", filename: "photo.jpg", mimeType: "image/jpeg", size: 3 }],
    };
    const file = new File([new Uint8Array([1, 2, 3])], "photo.jpg", { type: "image/jpeg" });

    await new FetchTransport("https://api.example.com").sendTurn(
      requestWithAttachments,
      () => {},
      new AbortController().signal,
      new Map([["a1", file]]),
    );

    assert.ok(capturedInit?.body instanceof FormData);
    const form = capturedInit.body as FormData;
    assert.deepEqual(JSON.parse(form.get("request") as string), requestWithAttachments);
    // FormData.get() returns its own File wrapper, not the exact object passed to append() — so
    // compare by content/identity fields rather than reference equality.
    const receivedFile = form.get("a1") as File;
    assert.ok(receivedFile instanceof File);
    assert.equal(receivedFile.name, "photo.jpg");
    assert.equal(receivedFile.type, "image/jpeg");
    assert.equal(receivedFile.size, 3);
    // No explicit Content-Type header — fetch/undici sets the multipart boundary itself; setting
    // one manually here would produce a boundary-less header the server can't parse.
    assert.equal((capturedInit?.headers as Record<string, string> | undefined)?.["Content-Type"], undefined);
  });

  /**
   * Covers `sendTurn`'s fallback to `POST {apiUrl}/chat/:turnId/resume` when the stream ends
   * without ever delivering a `done` event — a dropped connection, indistinguishable from a
   * clean-but-premature close purely by watching the stream. All tests use a tiny
   * `resumePollIntervalMs` so a "running" → poll-again path doesn't slow the suite down.
   */
  describe("resume fallback", () => {
    function eventFrame(event: ChatStreamMessage["event"]): string {
      return `data: ${JSON.stringify({ conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event })}\n\n`;
    }

    it("resumes after the stream ends mid-turn, skipping events already delivered live", async () => {
      const textMessage: ChatStreamMessage = { conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "text", content: "partial" } };
      const doneMessage: ChatStreamMessage = { conversationId: "conv-1", turnId: "turn-1", turnSequence: 1, timestamp: "t", event: { type: "done", turnId: "turn-1" } };
      const calls: string[] = [];

      globalThis.fetch = (async (url: string) => {
        calls.push(url);
        if (url.endsWith("/chat")) {
          // Delivers the text event, then the stream ends abruptly — no `done` frame.
          return new Response(sseBody(eventFrame(textMessage.event)), { status: 200 });
        }
        assert.equal(url, "https://api.example.com/chat/turn-1/resume");
        // The resume record has the FULL history (both events) — `alreadyEmitted()` should
        // make the transport skip the text one, which the live stream already delivered.
        return Response.json({ state: "completed", events: [textMessage, doneMessage] });
      }) as typeof fetch;

      const received: ChatStreamMessage[] = [];
      await new FetchTransport("https://api.example.com", 5).sendTurn(request, (m) => received.push(m), new AbortController().signal);

      assert.deepEqual(calls, ["https://api.example.com/chat", "https://api.example.com/chat/turn-1/resume"]);
      assert.equal(received.length, 2);
      assert.equal(received[0].event.type, "text");
      assert.equal(received[1].event.type, "done");
    });

    it("keeps polling while resume reports state: running, then finishes on completed", async () => {
      const statusMessage: ChatStreamMessage = { conversationId: "conv-1", turnId: "turn-1", turnSequence: 0, timestamp: "t", event: { type: "status", label: "Thinking…" } };
      const doneMessage: ChatStreamMessage = { conversationId: "conv-1", turnId: "turn-1", turnSequence: 1, timestamp: "t", event: { type: "done", turnId: "turn-1" } };
      let resumeCalls = 0;

      globalThis.fetch = (async (url: string) => {
        if (url.endsWith("/chat")) return new Response(sseBody(eventFrame(statusMessage.event)), { status: 200 });
        resumeCalls++;
        if (resumeCalls === 1) return Response.json({ state: "running", events: [statusMessage] });
        return Response.json({ state: "completed", events: [statusMessage, doneMessage] });
      }) as typeof fetch;

      const received: ChatStreamMessage[] = [];
      await new FetchTransport("https://api.example.com", 5).sendTurn(request, (m) => received.push(m), new AbortController().signal);

      assert.equal(resumeCalls, 2);
      assert.equal(received.length, 2); // the status event, delivered live, is never re-emitted from either resume poll
      assert.equal(received[0].event.type, "status");
      assert.equal(received[1].event.type, "done");
    });

    it("state: failed synthesizes an error+done pair from the recorded error", async () => {
      const recordedError = { category: "tool" as const, code: "tool_crashed", message: "The tool threw", retryable: false };
      globalThis.fetch = (async (url: string) => {
        if (url.endsWith("/chat")) return new Response(sseBody(""), { status: 200 }); // ends with zero events
        return Response.json({ state: "failed", error: recordedError });
      }) as typeof fetch;

      const received: ChatStreamMessage[] = [];
      await new FetchTransport("https://api.example.com", 5).sendTurn(request, (m) => received.push(m), new AbortController().signal);

      assert.equal(received.length, 2);
      assert.deepEqual(received[0].event, { type: "error", error: recordedError });
      assert.deepEqual(received[1].event, { type: "done", turnId: "turn-1" });
    });

    it("state: expired synthesizes a generic, retryable resume_expired error+done pair", async () => {
      globalThis.fetch = (async (url: string) => {
        if (url.endsWith("/chat")) return new Response(sseBody(""), { status: 200 });
        return Response.json({ state: "expired" });
      }) as typeof fetch;

      const received: ChatStreamMessage[] = [];
      await new FetchTransport("https://api.example.com", 5).sendTurn(request, (m) => received.push(m), new AbortController().signal);

      assert.equal(received.length, 2);
      assert.equal(received[0].event.type, "error");
      if (received[0].event.type === "error") {
        assert.equal(received[0].event.error.code, "resume_expired");
        assert.equal(received[0].event.error.retryable, true);
      }
      assert.equal(received[1].event.type, "done");
    });

    it("gives up and synthesizes a timeout error after exhausting resume attempts", async () => {
      let resumeCalls = 0;
      globalThis.fetch = (async (url: string) => {
        if (url.endsWith("/chat")) return new Response(sseBody(""), { status: 200 });
        resumeCalls++;
        return Response.json({ state: "running", events: [] }); // never resolves
      }) as typeof fetch;

      const received: ChatStreamMessage[] = [];
      await new FetchTransport("https://api.example.com", 1).sendTurn(request, (m) => received.push(m), new AbortController().signal);

      assert.equal(received.length, 2);
      assert.equal(received[0].event.type, "error");
      if (received[0].event.type === "error") assert.equal(received[0].event.error.code, "resume_timed_out");
      assert.equal(received[1].event.type, "done");
      assert.equal(resumeCalls, 60); // MAX_RESUME_ATTEMPTS
    });

    it("does not attempt to resume a deliberately aborted turn", async () => {
      let resumeAttempted = false;
      const controller = new AbortController();
      globalThis.fetch = (async (_url: string, init?: RequestInit) => {
        if ((init?.signal as AbortSignal | undefined)?.aborted) throw new DOMException("Aborted", "AbortError");
        resumeAttempted = true;
        return Response.json({ state: "expired" });
      }) as typeof fetch;

      // Aborted before the first fetch even resolves — simulates resetConversation()/destroy()
      // firing mid-turn.
      controller.abort();
      await assert.rejects(
        () => new FetchTransport("https://api.example.com", 5).sendTurn(request, () => {}, controller.signal),
      );
      assert.equal(resumeAttempted, false);
    });
  });
});
