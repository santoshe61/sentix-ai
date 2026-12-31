import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MAX_LOCATION_TEXT_LENGTH, type ChatStreamMessage } from "@sentix-ai/protocol";
import {
  WhatsAppChannelAdapter,
  downloadWhatsAppMedia,
  extractInboundMessages,
  verifyWebhookSignature,
} from "./whatsapp-channel.js";
import { WHATSAPP_WORDS } from "./whatsapp-reply.js";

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
    assert.deepEqual(result, [{ waMessageId: "wamid.2", from: "1555", timestampSeconds: "1001", media: { id: "media1", mimeType: "application/pdf", filename: "invoice.pdf", type: "document" } }]);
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

  it("parses a shared location, keeping the optional venue name and address", () => {
    const [message] = extractInboundMessages(
      webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "location", location: { latitude: 12.97, longitude: 77.59, name: "Cafe Roma", address: "12 Main St" } }]),
    );
    assert.deepEqual(message, {
      waMessageId: "m1",
      from: "a",
      timestampSeconds: "1",
      location: { latitude: 12.97, longitude: 77.59, name: "Cafe Roma", address: "12 Main St" },
    });
  });

  it("parses a bare location and cuts an over-long address instead of dropping it", () => {
    const [bare] = extractInboundMessages(webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "location", location: { latitude: 1, longitude: 2 } }]));
    assert.deepEqual(bare.location, { latitude: 1, longitude: 2 });
    const [long] = extractInboundMessages(
      webhookPayload([{ id: "m2", from: "a", timestamp: "1", type: "location", location: { latitude: 1, longitude: 2, address: "x".repeat(MAX_LOCATION_TEXT_LENGTH + 50) } }]),
    );
    assert.equal(long.location?.address?.length, MAX_LOCATION_TEXT_LENGTH);
  });

  it("parses a submitted Flow (nfm_reply) into form answers, without Meta's flow_token", () => {
    const [message] = extractInboundMessages(
      webhookPayload([
        {
          id: "m1", from: "a", timestamp: "1", type: "interactive",
          interactive: { type: "nfm_reply", nfm_reply: { name: "flow", body: "Sent", response_json: JSON.stringify({ flow_token: "t", email: "me@example.com", days: ["mon"] }) } },
        },
      ]),
    );
    assert.deepEqual(message, { waMessageId: "m1", from: "a", timestampSeconds: "1", form: { email: "me@example.com", days: ["mon"] } });
  });

  it("drops a submitted Flow whose answers cannot be read", () => {
    const broken = { id: "m1", from: "a", timestamp: "1", type: "interactive", interactive: { type: "nfm_reply", nfm_reply: { response_json: "{not json" } } };
    assert.deepEqual(extractInboundMessages(webhookPayload([broken])), []);
  });

  it("drops a location with missing or out-of-range coordinates", () => {
    assert.deepEqual(extractInboundMessages(webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "location", location: { latitude: 120, longitude: 2 } }])), []);
    assert.deepEqual(extractInboundMessages(webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "location", location: { latitude: "1", longitude: 2 } }])), []);
    assert.deepEqual(extractInboundMessages(webhookPayload([{ id: "m1", from: "a", timestamp: "1", type: "location" }])), []);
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

  it("uses the translated list button (cut to Meta's 24 characters) and the translated numbered-list instruction", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const words = { ...WHATSAPP_WORDS, listButton: "विकल्प चुनें और आगे बढ़ें अभी", replyWithNumber: "एक नंबर लिखें।" };
    const options = Array.from({ length: 5 }, (_, i) => ({ label: `Option number ${i}`, value: `v${i}` }));
    await adapter.send({ conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "options", label: "Pick", options } } }, "155", words);
    const list = JSON.parse(calls[0].init?.body as string);
    const button: string = list.interactive.action.button;
    assert.ok(button.length <= 24 && button.endsWith("…"), "cut to Meta's limit: " + button);

    const many = Array.from({ length: 12 }, (_, i) => ({ label: `Item ${i}`, value: `v${i}` }));
    await adapter.send({ conversationId: "c1", turnId: "t2", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "options", label: "Pick", options: many } } }, "155", words);
    const text = JSON.parse(calls[1].init?.body as string);
    assert.match(text.text.body, /एक नंबर लिखें।$/);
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
    assert.match(body.text.body, /Reply with a number\./);
  });

  it("sends each option's description as the second line of its list row, clipped to Meta's cap", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const options = [
      { label: "Basic", value: "b", description: "x".repeat(100) },
      { label: "Pro", value: "p", description: "For teams" },
      { label: "Plus", value: "pl" },
      { label: "Max", value: "m" },
    ];
    await adapter.send(
      { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "options", label: "Plan", options } } },
      "155",
    );
    const rows = JSON.parse(calls[0].init?.body as string).interactive.action.sections[0].rows;
    assert.equal(rows[0].description.length, 72);
    assert.equal(rows[1].description, "For teams");
    assert.equal("description" in rows[2], false);
  });

  it("sends a long label as numbered text instead of cutting it to 24 characters", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const long = "Talk to someone about my invoice";
    await adapter.send(
      { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "options", label: "Help", options: [{ label: long, value: "a" }, { label: "Other", value: "b" }] } } },
      "155",
    );
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "text");
    assert.match(body.text.body, new RegExp(`1\\. ${long}`));
  });

  it("sends a multiple-choice question as numbered text", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    await adapter.send(
      { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "options", label: "Toppings", multiple: true, options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] } } },
      "155",
    );
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "text");
    assert.match(body.text.body, /Reply with the numbers/);
  });

  it("sends a text question with its format hint and the way out", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    await adapter.send(
      { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "text_input", label: "Your email?", inputType: "email", required: false } } },
      "155",
    );
    const text = JSON.parse(calls[0].init?.body as string).text.body as string;
    assert.match(text, /Your email\?/);
    assert.match(text, /an email address/);
    assert.match(text, /reply skip/);
  });

  it("sends a file request saying what to send", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    await adapter.send(
      { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "attachment_request", label: "Your invoice", accept: "pdf" } } },
      "155",
    );
    assert.match(JSON.parse(calls[0].init?.body as string).text.body, /Send a PDF\./);
  });

  it("sends a link_button as a URL button, and as plain text when the link is not https", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const send = (url: string, label = "Log in") =>
      adapter.send(
        { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "link_button", label, url } } },
        "155",
      );
    await send("https://example.com/login");
    const cta = JSON.parse(calls[0].init?.body as string);
    assert.equal(cta.interactive.type, "cta_url");
    assert.deepEqual(cta.interactive.action.parameters, { display_text: "Log in", url: "https://example.com/login" });

    await send("https://example.com/login", "Log in to your account to continue");
    assert.equal(JSON.parse(calls[1].init?.body as string).interactive.action.parameters.display_text, "Open link");

    await send("/relative/path");
    const text = JSON.parse(calls[2].init?.body as string);
    assert.equal(text.type, "text");
    assert.equal(text.text.body, "Log in: /relative/path");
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

  it("sends a location_request as Meta's own location request message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "location_request", label: "Where should we deliver?" } },
    };
    await adapter.send(event, "155");
    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "interactive");
    assert.equal(body.interactive.type, "location_request_message");
    assert.deepEqual(body.interactive.action, { name: "send_location" });
    assert.match(body.interactive.body.text, /^Where should we deliver\?\nReply cancel to stop\.$/);
  });

  it("tells the visitor an optional location request can be skipped", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "location_request", label: "Share where you are", required: false } },
    };
    await adapter.send(event, "155");
    assert.match(JSON.parse(calls[0].init?.body as string).interactive.body.text, /reply skip to skip/);
  });

  it("sends a form that has a flowId as Meta's interactive flow message", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "form", label: "Quick survey", flowId: "999", cta: "Start the survey, it only takes a minute" } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "interactive");
    assert.equal(body.interactive.type, "flow");
    assert.equal(body.interactive.body.text, "Quick survey");
    assert.equal(body.interactive.action.name, "flow");
    const parameters = body.interactive.action.parameters;
    assert.equal(parameters.flow_message_version, "3");
    assert.equal(parameters.flow_id, "999");
    assert.equal(parameters.mode, "published");
    assert.equal(parameters.flow_action, "navigate");
    assert.ok(parameters.flow_cta.length <= 30, "the button text is cut to Meta's advised length");
    assert.ok(typeof parameters.flow_token === "string" && parameters.flow_token.length > 0);
  });

  it("sends a form with only fields as plain questions when no Flow was made for it", async () => {
    const { fetchImpl, calls } = fakeFetch();
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
    const event: ChatStreamMessage = {
      conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t",
      event: { type: "ui", block: { kind: "form", label: "Book", fields: [{ key: "n", kind: "text_input", label: "Your name" }] } },
    };
    await adapter.send(event, "155");
    const body = JSON.parse(calls[0].init?.body as string);
    assert.equal(body.type, "text");
    assert.match(body.text.body, /^Book\n- Your name\n/);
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

  for (const type of ["status", "tool_call", "tool_result", "signal", "done"] as const) {
    it(`makes no API call for a "${type}" event (no WhatsApp equivalent)`, async () => {
      const { fetchImpl, calls } = fakeFetch();
      const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl);
      const base = { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t" };
      const event =
        type === "status" ? { ...base, event: { type, label: "x" } } :
        type === "tool_call" ? { ...base, event: { type, toolCallId: "c", name: "n", input: {} } } :
        type === "tool_result" ? { ...base, event: { type, toolCallId: "c", output: {} } } :
        type === "signal" ? { ...base, event: { type, name: "sentix.locale", payload: { locale: "hi" } } } :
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
      // WhatsApp draws `media` itself, so a server need not send it the link as text as well.
      uiKinds: ["media"],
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
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", media: { id: "media1", mimeType: "image/jpeg", type: "image" } },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
      attachment,
    });
    assert.deepEqual(request.attachments, [attachment]);
  });

  it("carries a shared place as message.location, apart from the text", async () => {
    const adapter = new WhatsAppChannelAdapter("token", "phone-id");
    const place = { latitude: 12.97, longitude: 77.59, name: "Cafe Roma" };
    const request = await adapter.ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", location: place },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
      reply: { content: "", location: place, answer: true },
    });
    assert.deepEqual(request.message, { content: "", source: "user", location: place, answer: true });
    // Even with no interpreted reply the place still travels.
    const plain = await adapter.ingest({
      message: { waMessageId: "w2", from: "155", timestampSeconds: "1", location: place },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-2",
    });
    assert.deepEqual(plain.message, { content: "", source: "user", location: place });
  });

  it("carries submitted form answers as message.form, apart from the text", async () => {
    const adapter = new WhatsAppChannelAdapter("token", "phone-id");
    const form = { email: "me@example.com", days: ["mon"] };
    const request = await adapter.ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", form },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
      reply: { content: "", form, answer: true },
    });
    assert.deepEqual(request.message, { content: "", source: "user", form, answer: true });
    const plain = await adapter.ingest({
      message: { waMessageId: "w2", from: "155", timestampSeconds: "1", form },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-2",
    });
    assert.deepEqual(plain.message, { content: "", source: "user", form });
  });

  it("marks the message as an answer, and carries the mapped selection, when the reply says so", async () => {
    const adapter = new WhatsAppChannelAdapter("token", "phone-id");
    const request = await adapter.ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", text: "1, 3" },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
      reply: { content: "1, 3", selection: { value: ["a", "c"] }, answer: true },
    });
    assert.deepEqual(request.message, { content: "1, 3", source: "user", selection: { value: ["a", "c"] }, answer: true });
  });
});

describe("WhatsAppChannelAdapter — typing indicator and reply context", () => {
  it("shows typing through Meta's mark-as-read call with a typing_indicator", async () => {
    const { fetchImpl, calls } = fakeFetch();
    await new WhatsAppChannelAdapter("token", "phone-id", fetchImpl).showTyping("wamid.in.1");

    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/phone-id\/messages$/);
    assert.deepEqual(JSON.parse(calls[0].init?.body as string), {
      messaging_product: "whatsapp",
      status: "read",
      message_id: "wamid.in.1",
      typing_indicator: { type: "text" },
    });
  });

  it("swallows a failed typing call (Meta error or no network)", async () => {
    const refused = (async () => new Response('{"error":{"code":131009}}', { status: 400 })) as typeof fetch;
    const offline = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    await new WhatsAppChannelAdapter("token", "phone-id", refused).showTyping("wamid.in.1");
    await new WhatsAppChannelAdapter("token", "phone-id", offline).showTyping("wamid.in.1");
  });

  it("reads the id of the message a visitor swipe-replied to, for any message type", () => {
    const [text, tap] = extractInboundMessages(
      webhookPayload([
        { id: "m1", from: "a", timestamp: "1", type: "text", text: { body: "yes" }, context: { from: "p", id: "wamid.out.7" } },
        { id: "m2", from: "a", timestamp: "1", type: "interactive", interactive: { button_reply: { id: "x", title: "X" } }, context: { id: "wamid.out.8" } },
      ]),
    );
    assert.equal(text.replyToId, "wamid.out.7");
    assert.equal(tap.replyToId, "wamid.out.8");
  });

  it("has no replyToId when the message quotes nothing, or the context carries no id", () => {
    const [plain, forwarded] = extractInboundMessages(
      webhookPayload([
        { id: "m1", from: "a", timestamp: "1", type: "text", text: { body: "hi" } },
        { id: "m2", from: "a", timestamp: "1", type: "text", text: { body: "hi" }, context: { forwarded: true } },
      ]),
    );
    assert.equal(plain.replyToId, undefined);
    assert.equal(forwarded.replyToId, undefined);
  });

  it("reports the id Meta gives each sent message, with its words", async () => {
    const reported: Array<{ id: string; text: string }> = [];
    const fetchImpl = (async () => new Response('{"messages":[{"id":"wamid.out.1"}]}', { status: 200 })) as typeof fetch;
    const adapter = new WhatsAppChannelAdapter("token", "phone-id", fetchImpl, async (sent) => {
      reported.push(sent);
    });
    await adapter.send(textEvent("Your order ships Tuesday."), "155");
    await adapter.send(
      { conversationId: "c1", turnId: "t1", turnSequence: 0, timestamp: "t", event: { type: "ui", block: { kind: "options", label: "Pick one", options: [{ label: "A", value: "a" }] } } },
      "155",
    );
    assert.deepEqual(reported, [
      { id: "wamid.out.1", text: "Your order ships Tuesday." },
      { id: "wamid.out.1", text: "Pick one" },
    ]);
  });

  it("still delivers when the response has no id or the report callback throws", async () => {
    const noId = fakeFetch();
    await new WhatsAppChannelAdapter("token", "phone-id", noId.fetchImpl, async () => {
      throw new Error("must not be reached without an id");
    }).send(textEvent("hello"), "155");
    assert.equal(noId.calls.length, 1);

    const fetchImpl = (async () => new Response('{"messages":[{"id":"wamid.out.1"}]}', { status: 200 })) as typeof fetch;
    await new WhatsAppChannelAdapter("token", "phone-id", fetchImpl, async () => {
      throw new Error("store is down");
    }).send(textEvent("hello"), "155");
  });

  it("sends the quoted words as message.replyTo", async () => {
    const request = await new WhatsAppChannelAdapter("token", "phone-id").ingest({
      message: { waMessageId: "w1", from: "155", timestampSeconds: "1", text: "yes" },
      conversationId: "conv-1",
      token: "155",
      turnId: "turn-1",
      replyToText: "Shall I book Tuesday?",
    });
    assert.deepEqual(request.message, { content: "yes", source: "user", replyTo: { content: "Shall I book Tuesday?" } });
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
