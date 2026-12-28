import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ChatStreamMessage, MediaBlock } from "@sentix-ai/protocol";
import { WhatsAppChannelAdapter, isVideoFile } from "./whatsapp-channel.js";

/**
 * How a `media` block reaches WhatsApp: a picture as an image message, a video file as a video
 * message, a video service's page as a text link; the caption rides along; and when Meta refuses
 * the media message the visitor still gets the words and the link as text.
 */
function fakeFetch(responses: Response[] = []): { fetchImpl: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return responses[i++] ?? new Response(null, { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const message = (block: MediaBlock): ChatStreamMessage => ({
  conversationId: "c1",
  turnId: "t1",
  turnSequence: 0,
  timestamp: "t",
  event: { type: "ui", block },
});

const bodyOf = (call: { init?: RequestInit }): Record<string, any> => JSON.parse(call.init?.body as string);

describe("isVideoFile", () => {
  it("accepts .mp4, .3gp and .3gpp paths whatever the case and query, nothing else", () => {
    for (const url of ["https://e.com/a.mp4", "https://e.com/a.MP4?x=1", "https://e.com/a/b.3gp", "https://e.com/a.3gpp#t"]) assert.equal(isVideoFile(url), true, url);
    for (const url of ["https://e.com/a.mov", "https://e.com/a.mp4.html", "https://e.com/watch?v=a.mp4", "https://e.com/mp4", "not a url"]) assert.equal(isVideoFile(url), false, url);
  });
});

describe("WhatsApp media delivery", () => {
  it("sends a picture as an image message with its caption", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "image", url: "https://e.com/a.jpg", caption: "Front view" }), "155");
    assert.equal(calls.length, 1);
    assert.deepEqual(bodyOf(calls[0]), { messaging_product: "whatsapp", to: "155", type: "image", image: { link: "https://e.com/a.jpg", caption: "Front view" } });
  });

  it("sends a picture without a caption without an empty caption field", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "image", url: "https://e.com/a.jpg" }), "155");
    assert.deepEqual(bodyOf(calls[0]).image, { link: "https://e.com/a.jpg" });
  });

  it("cuts a long caption to the 1024-character body limit", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "image", url: "https://e.com/a.jpg", caption: "x".repeat(1024) }), "155");
    assert.ok(bodyOf(calls[0]).image.caption.length <= 1024);
  });

  it("sends several pictures one message each, in order", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("t", "p", fetchImpl);
    for (const n of [1, 2, 3]) await adapter.send(message({ kind: "media", type: "image", url: `https://e.com/${n}.jpg`, caption: `P${n}` }), "155");
    assert.deepEqual(calls.map((c) => bodyOf(c).image.link), ["https://e.com/1.jpg", "https://e.com/2.jpg", "https://e.com/3.jpg"]);
  });

  it("sends a video file as a video message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "video", url: "https://e.com/tour.mp4", caption: "Tour" }), "155");
    assert.deepEqual(bodyOf(calls[0]), { messaging_product: "whatsapp", to: "155", type: "video", video: { link: "https://e.com/tour.mp4", caption: "Tour" } });
  });

  it("sends a video service's page as a text link, never as a video message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "video", url: "https://youtu.be/dQw4w9WgXcQ", caption: "Tour" }), "155");
    assert.equal(calls.length, 1);
    const body = bodyOf(calls[0]);
    assert.equal(body.type, "text");
    assert.equal(body.text.body, "Tour\nhttps://youtu.be/dQw4w9WgXcQ");
  });

  it("uses the block's own fallback text for that link when it has one", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "video", url: "https://youtu.be/dQw4w9WgXcQ", fallback: "Watch the tour: https://youtu.be/dQw4w9WgXcQ" }), "155");
    assert.equal(bodyOf(calls[0]).text.body, "Watch the tour: https://youtu.be/dQw4w9WgXcQ");
  });

  it("when Meta refuses the picture, the caption and link are sent as text instead", async () => {
    const { fetchImpl, calls } = fakeFetch([new Response("bad media", { status: 400 })]);
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "image", url: "https://e.com/a.jpg", caption: "Front view" }), "155");
    assert.equal(calls.length, 2);
    assert.equal(bodyOf(calls[0]).type, "image");
    assert.equal(bodyOf(calls[1]).type, "text");
    assert.equal(bodyOf(calls[1]).text.body, "Front view\nhttps://e.com/a.jpg");
  });

  it("when Meta refuses the video file, the same text fallback is sent", async () => {
    const { fetchImpl, calls } = fakeFetch([new Response("too big", { status: 400 })]);
    await new WhatsAppChannelAdapter("t", "p", fetchImpl).send(message({ kind: "media", type: "video", url: "https://e.com/big.mp4" }), "155");
    assert.equal(bodyOf(calls[1]).text.body, "https://e.com/big.mp4");
  });
});
