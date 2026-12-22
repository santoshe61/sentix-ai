import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { ChatStreamMessage } from "@sentix-ai/protocol";
import {
  WhatsAppChannelAdapter,
  downloadWhatsAppMedia,
  extractInboundMessages,
  verifyWebhookSignature,
} from "./whatsapp-channel.js";

const SECRET = "test-app-secret";

function sign(body: string, secret = SECRET): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("hex")}`;
}

describe("verifyWebhookSignature", () => {
  it("accepts a correctly-signed body", () => {
    const body = Buffer.from('{"a":1}', "utf8");
    assert.equal(verifyWebhookSignature(body, sign('{"a":1}'), SECRET), true);
  });

  it("rejects a body that doesn't match its signature (tampered in transit)", () => {
    const signature = sign('{"a":1}');
    const tamperedBody = Buffer.from('{"a":2}', "utf8");
    assert.equal(verifyWebhookSignature(tamperedBody, signature, SECRET), false);
  });

  it("rejects a signature computed with the wrong secret", () => {
    const body = Buffer.from('{"a":1}', "utf8");
    assert.equal(verifyWebhookSignature(body, sign('{"a":1}', "wrong-secret"), SECRET), false);
  });

  it("rejects a missing signature header", () => {
    assert.equal(verifyWebhookSignature(Buffer.from("{}"), undefined, SECRET), false);
  });

  it("rejects a malformed signature header (wrong scheme, non-hex)", () => {
    assert.equal(verifyWebhookSignature(Buffer.from("{}"), "sha1=abcd", SECRET), false);
    assert.equal(verifyWebhookSignature(Buffer.from("{}"), "sha256=not-hex-zz", SECRET), false);
  });
});

function webhookPayload(messages: unknown[]): unknown {
  return { object: "whatsapp_business_account", entry: [{ id: "e1", changes: [{ value: { messages }, field: "messages" }] }] };
}

describe("extractInboundMessages", () => {
  it("extracts a single text message", () => {
    const result = extractInboundMessages(
      webhookPayload([{ id: "wamid.1", from: "15551234567", timestamp: "1000", type: "text", text: { body: "hi" } }]),
    );
    assert.deepEqual(result, [{ waMessageId: "wamid.1", from: "15551234567", timestampSeconds: "1000", text: "hi" }]);
  });

  it("extracts a media message with filename", () => {
    const result = extractInboundMessages(
      webhookPayload([{ id: "wamid.2", from: "1555", timestamp: "1001", type: "document", document: { id: "media1", mime_type: "application/pdf", filename: "invoice.pdf" } }]),
    );
    assert.deepEqual(result, [{ waMessageId: "wamid.2", from: "1555", timestampSeconds: "1001", media: { id: "media1", mimeType: "application/pdf", filename: "invoice.pdf" } }]);
  });

  it("batches multiple messages across entries and changes", () => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        { id: "e1", changes: [{ value: { messages: [{ id: "m1", from: "a", timestamp: "1", type: "text", text: { body: "one" } }] } }] },
        { id: "e2", changes: [{ value: { messages: [{ id: "m2", from: "b", timestamp: "2", type: "text", text: { body: "two" } }] } }] },
      ],
    };
    const result = extractInboundMessages(payload);
    assert.equal(result.length, 2);
    assert.equal(result[0].text, "one");
    assert.equal(result[1].text, "two");
  });

  it("returns an empty array for a payload with no messages (e.g. a status-update webhook)", () => {
    assert.deepEqual(extractInboundMessages({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { statuses: [{}] } }] }] }), []);
  });

  it("returns an empty array for a completely malformed payload", () => {
    assert.deepEqual(extractInboundMessages({ garbage: true }), []);
    assert.deepEqual(extractInboundMessages(null), []);
    assert.deepEqual(extractInboundMessages("not an object"), []);
  });

  it("maps a button tap to its title as the text and its id as the selection (B3)", () => {
    const result = extractInboundMessages(
      webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "billing", title: "Billing" } } }]),
    );
    assert.deepEqual(result, [{ waMessageId: "m1", from: "a", timestampSeconds: "1", text: "Billing", selectionValue: "billing" }]);
  });

  it("maps a list row tap the same way (B3)", () => {
    const result = extractInboundMessages(
      webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "interactive", interactive: { type: "list_reply", list_reply: { id: "support", title: "Support", description: "x" } } }]),
    );
    assert.deepEqual(result, [{ waMessageId: "m1", from: "a", timestampSeconds: "1", text: "Support", selectionValue: "support" }]);
  });

  it("skips an interactive message with no usable reply", () => {
    assert.deepEqual(extractInboundMessages(webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "interactive", interactive: { type: "nfm_reply" } }])), []);
  });

  it("keeps a media caption as the message text (B3)", () => {
    const [message] = extractInboundMessages(
      webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "image", image: { id: "media1", mime_type: "image/jpeg", caption: "my invoice" } }]),
    );
    assert.equal(message.text, "my invoice");
    assert.equal(message.media?.id, "media1");
  });

  it("skips a message of an unrecognized type", () => {
    assert.deepEqual(extractInboundMessages(webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "reaction", reaction: {} }])), []);
  });
});

/** Captures every call the adapter makes through its injected `fetchImpl`, so tests can assert
 *  on the exact Graph API request shape without a real network call. */
function fakeFetch(responses: Response[] = []): { fetchImpl: typeof fetch; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return responses[i++] ?? new Response(null, { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function textEvent(content: string): ChatStreamMessage {
  return { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "text", content } };
}

describe("WhatsAppChannelAdapter.send", () => {
  it("sends a text event as a plain text message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    await adapter.send(textEvent("hello there"), "15551234567");

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/phone-id\/messages$/);
    const body = JSON.parse(calls[0].init?.body as string);
    assert.deepEqual(body, { messaging_product: "whatsapp", to: "15551234567", type: "text", text: { body: "hello there" } });
    assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, "Bearer token");
  });

  it("downgrades a short options block to reply buttons", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "options", label: "Pick one", options: [{ label: "Yes", value: "y" }, { label: "No", value: "n" }] } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.interactive.type, "button");
    assert.equal(body.interactive.action.buttons.length, 2);
  });

  it("downgrades a long/many-option options block to a list", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const options = Array.from({ length: 5 }, (_, i) => ({ label: `Option number ${i}`, value: `v${i}` }));
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "options", label: "Pick one", options } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.interactive.type, "list");
    assert.equal(body.interactive.action.sections[0].rows.length, 5);
  });

  it("falls back to numbered text when there are more than 10 options", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const options = Array.from({ length: 11 }, (_, i) => ({ label: `Opt ${i}`, value: `v${i}` }));
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "options", label: "Pick one", options } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "text");
    assert.match(body.text.body, /1\. Opt 0/);
    assert.match(body.text.body, /11\. Opt 10/);
  });

  it("sends a download_artifact image block as an image link message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "download_artifact", filename: "photo.jpg", mimeType: "image/jpeg", size: 10, url: "https://x.example/photo.jpg" } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "image");
    assert.equal(body.image.link, "https://x.example/photo.jpg");
  });

  it("sends a download_artifact non-image block as a document link message with filename", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "download_artifact", filename: "invoice.pdf", mimeType: "application/pdf", size: 10, url: "https://x.example/i.pdf" } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "document");
    assert.equal(body.document.link, "https://x.example/i.pdf");
    assert.equal(body.document.filename, "invoice.pdf");
  });

  it("sends an error event's message as plain text", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "error", error: { category: "internal", code: "x", message: "Something went wrong", retryable: false } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.text.body, "Something went wrong");
  });

  for (const type of ["status", "tool_call", "tool_result", "authentication", "done"] as const) {
    it(`makes no API call for a "${type}" event (no WhatsApp equivalent)`, async () => {
      const { fetchImpl, calls } = fakeFetch();
      const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
      const base = { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t" };
      const event =
        type === "status" ? { ...base, event: { type, label: "x" } } :
        type === "tool_call" ? { ...base, event: { type, toolCallId: "c", name: "n", input: {} } } :
        type === "tool_result" ? { ...base, event: { type, toolCallId: "c", output: {} } } :
        type === "authentication" ? { ...base, event: { type, isAuth: true } } :
        { ...base, event: { type, turnId: "t1" } };
      await adapter.send(event as ChatStreamMessage, "155");
      assert.equal(calls.length, 0);
    });
  }

  it("throws when the Graph API returns a non-2xx response", async () => {
    const { fetchImpl } = fakeFetch([new Response("bad request", { status: 400 })]);
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    await assert.rejects(adapter.send(textEvent("hi"), "155"), /400/);
  });
});

describe("WhatsAppChannelAdapter.ingest", () => {
  it("builds a ChatTurnRequest from the assembled inbound-message input", async () => {
    const adapter = new WhatsAppChannelAdapter("token", "phone-id");
    const request = await adapter.ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", text: "hello" },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
    });
    assert.deepEqual(request, {
      conversationId: "conv-1",
      turnId: "turn-1",
      message: { content: "hello", source: "user" },
      token: "155",
      attachments: undefined,
    });
  });

  it("carries a tapped option's id as the selection (B3)", async () => {
    const adapter = new WhatsAppChannelAdapter("token", "phone-id");
    const request = await adapter.ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", text: "Billing", selectionValue: "billing" },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
    });
    assert.deepEqual(request.message, { content: "Billing", source: "user", selection: { value: "billing" } });
  });

  it("includes attachment metadata when present", async () => {
    const adapter = new WhatsAppChannelAdapter("token", "phone-id");
    const attachment = { id: "media1", filename: "photo.jpg", mimeType: "image/jpeg", size: 100 };
    const request = await adapter.ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", media: { id: "media1", mimeType: "image/jpeg" } },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
      attachment,
    });
    assert.deepEqual(request.attachments, [attachment]);
  });
});

describe("downloadWhatsAppMedia", () => {
  it("resolves the media id to a URL, then downloads it", async () => {
    const { fetchImpl, calls } = fakeFetch([
      Response.json({ url: "https://media.example/f" }),
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
    ]);
    const result = await downloadWhatsAppMedia({ id: "media1", mimeType: "image/jpeg" }, "token", fetchImpl);
    assert.deepEqual([...result.data], [1, 2, 3]);
    assert.equal(result.size, 3);
    assert.match(calls[0].url, /\/media1$/);
    assert.equal(calls[1].url, "https://media.example/f");
    assert.equal((calls[1].init?.headers as Record<string, string>).Authorization, "Bearer token");
  });

  it("throws when the media-id lookup fails", async () => {
    const { fetchImpl } = fakeFetch([new Response(null, { status: 404 })]);
    await assert.rejects(downloadWhatsAppMedia({ id: "media1", mimeType: "image/jpeg" }, "token", fetchImpl), /404/);
  });

  it("throws when the lookup response has no url", async () => {
    const { fetchImpl } = fakeFetch([Response.json({})]);
    await assert.rejects(downloadWhatsAppMedia({ id: "media1", mimeType: "image/jpeg" }, "token", fetchImpl), /no url/);
  });

  it("throws when the actual file download fails", async () => {
    const { fetchImpl } = fakeFetch([Response.json({ url: "https://media.example/f" }), new Response(null, { status: 500 })]);
    await assert.rejects(downloadWhatsAppMedia({ id: "media1", mimeType: "image/jpeg" }, "token", fetchImpl), /500/);
  });
});
