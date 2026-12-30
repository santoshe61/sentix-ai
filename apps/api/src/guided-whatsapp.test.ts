import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { GuidedFlow, Store } from "@sentix-ai/types";
import { createSentixGuidedServer } from "./guided-server.js";

/**
 * A guided flow served over WhatsApp: the same flow the web widget gets, reached through Meta's
 * webhook. Meta's Graph API is faked by wrapping the global `fetch` (calls to graph.facebook.com
 * are recorded, calls to the local test server pass through), so every message the flow sends to
 * the visitor can be read back.
 */

class MemoryStore implements Store {
  private readonly map = new Map<string, unknown>();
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

const SECRET = "app-secret";
const flow: GuidedFlow = {
  start: "start",
  onUnmatched: "start",
  nodes: {
    start: {
      kind: "message",
      text: "How can I help?",
      options: [
        { label: "Contact me", value: "contact", next: "email" },
        { label: "Hours", value: "hours", next: "hours" },
        { label: "Deliver here", value: "deliver", next: "where" },
      ],
    },
    where: { kind: "locate", prompt: "Where should we deliver?", save: "place", next: "delivered" },
    delivered: { kind: "end", text: "We will deliver to that spot." },
    email: { kind: "ask", prompt: "What is your email?", input: { inputType: "email" }, save: "email", next: "thanks" },
    thanks: { kind: "end", text: "Thanks, we will write to you." },
    hours: { kind: "end", text: "We are open 9 to 5." },
  },
};

let server: Server;
let baseUrl: string;
const realFetch = globalThis.fetch;
/** Bodies sent to Meta's send API, in order. */
let sent: Array<Record<string, any>> = [];
let messageCounter = 0;

before(async () => {
  // The fake must be in place BEFORE the server is created: the WhatsApp channel captures the
  // global `fetch` when it is constructed.
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).startsWith("https://graph.facebook.com/")) {
      sent.push(JSON.parse(init?.body as string));
      return new Response("{}", { status: 200 });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  const guided = createSentixGuidedServer({
    flow,
    store: new MemoryStore(),
    whatsapp: { appSecret: SECRET, accessToken: "tok", phoneNumberId: "pn1", verifyToken: "v" },
  });
  server = createServer(guided.handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Posts one signed inbound message and returns once the flow has sent all of its replies. */
async function inbound(message: Record<string, unknown>): Promise<void> {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{ changes: [{ value: { messages: [{ id: `wamid.${++messageCounter}`, from: "155", timestamp: "1", ...message }] } }] }],
  };
  const raw = JSON.stringify(payload);
  const signature = `sha256=${crypto.createHmac("sha256", SECRET).update(raw).digest("hex")}`;
  const response = await realFetch(`${baseUrl}/webhooks/whatsapp`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature },
    body: raw,
  });
  assert.equal(response.status, 200);
}

const typed = (body: string) => inbound({ type: "text", text: { body } });
const tapped = (id: string, title: string) => inbound({ type: "interactive", interactive: { button_reply: { id, title } } });
/** Every plain text body sent so far. */
const textBodies = (): string[] => sent.flatMap((b) => (b.type === "text" ? [b.text.body as string] : []));

describe("createSentixGuidedServer over WhatsApp", () => {
  it("shows the start menu as buttons, then asks the question after a tap", async () => {
    sent = [];
    await typed("hi");
    const menu = sent.find((b) => b.type === "interactive");
    assert.ok(menu, "the options went out as an interactive message");
    assert.equal(menu.interactive.type, "button");
    assert.deepEqual(menu.interactive.action.buttons.map((b: any) => b.reply.id), ["contact", "hours", "deliver"]);

    sent = [];
    await tapped("contact", "Contact me");
    assert.ok(textBodies().some((t) => t.includes("What is your email?") && t.includes("an email address")), "the question carries its format hint");
  });

  it("takes the typed reply as the answer, re-asks when it is not valid, and finishes when it is", async () => {
    sent = [];
    await typed("not an email");
    assert.ok(textBodies().some((t) => t.includes("What is your email?")), "the same question is asked again");
    assert.ok(!textBodies().some((t) => t.includes("Thanks")), "the flow did not move on");

    sent = [];
    await typed("me@example.com");
    assert.ok(textBodies().some((t) => t.includes("Thanks, we will write to you.")));
  });

  it("asks for a location with Meta's location request, refuses words, and moves on when a place is shared", async () => {
    sent = [];
    await typed("hi");
    sent = [];
    await tapped("deliver", "Deliver here");
    const isLocationRequest = (b: Record<string, any>): boolean => b.type === "interactive" && b.interactive.type === "location_request_message";
    const request = sent.find(isLocationRequest);
    assert.ok(request, "the question went out as a location request message");
    assert.deepEqual(request.interactive.action, { name: "send_location" });
    assert.match(request.interactive.body.text, /Where should we deliver\?/);

    // Words are not a place: the flow stays and asks again.
    sent = [];
    await typed("somewhere nearby");
    assert.ok(sent.some(isLocationRequest), "the location request is sent again");
    assert.ok(!textBodies().some((t) => t.includes("We will deliver")), "the flow did not move on");

    // The visitor's location message answers it.
    sent = [];
    await inbound({ type: "location", location: { latitude: 12.97, longitude: 77.59, name: "Cafe Roma" } });
    assert.ok(textBodies().some((t) => t.includes("We will deliver to that spot.")));
  });

  it("cancel leaves a question and goes back to the menu", async () => {
    sent = [];
    await typed("hi");
    await tapped("contact", "Contact me");
    sent = [];
    await typed("cancel");
    assert.ok(sent.some((b) => b.type === "interactive" && b.interactive.body.text.includes("Please choose")), "the menu is shown again");
  });
});
