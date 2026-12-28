import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDED_START_VALUE, type ChatEvent } from "@sentix-ai/protocol";
import type { GuidedContext, GuidedFlow, Store } from "@sentix-ai/types";
import { GuidedEngine, type GuidedTurnInput } from "./engine.js";
import { createBuiltinMatcher } from "./matcher.js";
import { resolveGuidedStrings } from "./strings.js";

/**
 * Every static, user-visible string of a flow can be a function of the turn's context, so one
 * conversation can show the login prompt, a file request with its skip button, a question, a
 * location request and an end node in two languages on two turns.
 */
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

type User = { id: string };

/** Picks the text for the turn's language. */
const pick = (ctx: GuidedContext<User>, en: string, hi: string): string => (ctx.locale === "hi" ? hi : en);

const flow: GuidedFlow<User> = {
  start: "start",
  onUnmatched: "start",
  authRequired: {
    text: (ctx) => pick(ctx, "Please log in.", "कृपया लॉग इन करें।"),
    linkLabel: async (ctx) => pick(ctx, "Log in", "लॉग इन"),
    linkUrl: "/login",
  },
  nodes: {
    start: {
      kind: "message",
      text: (ctx) => pick(ctx, "How can I help?", "मैं कैसे मदद करूँ?"),
      hint: (ctx) => pick(ctx, "Pick one.", "एक चुनें।"),
      options: [
        { label: "Photos", value: "photos", next: "photos" },
        { label: "Name", value: "name", next: "name" },
        { label: "Place", value: "place", next: "place" },
        { label: "Orders", value: "orders", next: "orders" },
        { label: "Bye", value: "bye", next: "bye" },
        { label: "Broken", value: "broken", next: "broken" },
      ],
    },
    photos: {
      kind: "attach",
      prompt: (ctx) => pick(ctx, "Send photos", "फ़ोटो भेजें"),
      hint: (ctx) => pick(ctx, "Up to 3.", "अधिकतम 3।"),
      accept: "image",
      skip: { label: (ctx) => pick(ctx, "Skip photos", "फ़ोटो छोड़ें"), next: "start" },
      onFiles: async () => ({ messages: ["ok"], next: "start" }),
    },
    name: {
      kind: "ask",
      prompt: (ctx) => pick(ctx, "Your name?", "आपका नाम?"),
      input: async (ctx) => ({ placeholder: pick(ctx, "Type here", "यहाँ लिखें") }),
      save: "name",
      next: "start",
    },
    place: {
      kind: "locate",
      prompt: (ctx) => pick(ctx, "Share your place", "अपनी जगह भेजें"),
      hint: (ctx) => pick(ctx, "Only once.", "सिर्फ़ एक बार।"),
      save: "place",
      next: "start",
    },
    orders: { kind: "message", requiresAuth: true, text: "Orders", options: [{ label: "Home", value: "home", next: "start" }] },
    bye: {
      kind: "end",
      text: (ctx) => pick(ctx, "Goodbye.", "अलविदा।"),
      hint: (ctx) => pick(ctx, "See you.", "फिर मिलेंगे।"),
    },
    broken: { kind: "end", text: (() => 42) as unknown as string },
  },
};

function harness() {
  const engine = new GuidedEngine<User>({
    flow,
    store: new MemoryStore(),
    strings: resolveGuidedStrings(),
    matchIntent: createBuiltinMatcher(),
    conversationTtlSeconds: 1800,
  });
  let n = 0;
  return async (input: Partial<GuidedTurnInput<User>>): Promise<ChatEvent[]> => {
    const events: ChatEvent[] = [];
    await engine.handleTurn({ conversationId: "c1", turnId: `t${++n}`, text: "", ...input }, (e) => events.push(e));
    return events;
  };
}

const texts = (events: ChatEvent[]): Array<{ content: string; hint?: string }> =>
  events.flatMap((e) => (e.type === "text" ? [{ content: e.content, ...(e.hint ? { hint: e.hint } : {}) }] : []));
const blocks = (events: ChatEvent[]) => events.flatMap((e) => (e.type === "ui" ? [e.block as unknown as Record<string, unknown>] : []));

test("localized flow text: a message node's text and hint follow the turn's language", async () => {
  const turn = harness();
  assert.deepEqual(texts(await turn({ selectionValue: GUIDED_START_VALUE, locale: "en" })), [{ content: "How can I help?", hint: "Pick one." }]);
  // A tap on the start node's own entry via the menu returns here in the other language.
  const hindi = await turn({ selectionValue: GUIDED_START_VALUE, locale: "hi" });
  assert.deepEqual(texts(hindi), [{ content: "मैं कैसे मदद करूँ?", hint: "एक चुनें।" }]);
});

test("localized flow text: an attach node's prompt, hint and skip button", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const english = await turn({ selectionValue: "photos", locale: "en" });
  const enRequest = blocks(english).find((b) => b.kind === "attachment_request");
  assert.equal(enRequest?.label, "Send photos");
  assert.equal(enRequest?.hint, "Up to 3.");
  assert.equal((blocks(english).find((b) => b.kind === "options")?.options as Array<{ label: string }>)[0].label, "Skip photos");

  await turn({ selectionValue: GUIDED_START_VALUE });
  const hindi = await turn({ selectionValue: "photos", locale: "hi" });
  assert.equal(blocks(hindi).find((b) => b.kind === "attachment_request")?.label, "फ़ोटो भेजें");
  assert.equal((blocks(hindi).find((b) => b.kind === "options")?.options as Array<{ label: string }>)[0].label, "फ़ोटो छोड़ें");
});

test("localized flow text: an ask node's prompt and its input as a function", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const hindi = await turn({ selectionValue: "name", locale: "hi" });
  const card = blocks(hindi).find((b) => b.kind === "text_input");
  assert.equal(card?.label, "आपका नाम?");
  assert.equal(card?.placeholder, "यहाँ लिखें");
});

test("localized flow text: a locate node's prompt and hint", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const hindi = await turn({ selectionValue: "place", locale: "hi" });
  const card = blocks(hindi).find((b) => b.kind === "location_request");
  assert.equal(card?.label, "अपनी जगह भेजें");
  assert.equal(card?.hint, "सिर्फ़ एक बार।");
});

test("localized flow text: an end node's text and hint", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  assert.deepEqual(texts(await turn({ selectionValue: "bye", locale: "hi" })), [{ content: "अलविदा।", hint: "फिर मिलेंगे।" }]);
});

test("localized flow text: the login prompt and its link label follow the language, on two turns of one conversation", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const english = await turn({ selectionValue: "orders", locale: "en" });
  assert.equal(texts(english)[0].content, "Please log in.");
  assert.equal(blocks(english).find((b) => b.kind === "link_button")?.label, "Log in");
  const hindi = await turn({ selectionValue: "orders", locale: "hi" });
  assert.equal(texts(hindi)[0].content, "कृपया लॉग इन करें।");
  const link = blocks(hindi).find((b) => b.kind === "link_button");
  assert.equal(link?.label, "लॉग इन");
  assert.equal(link?.url, "/login");
});

test("localized flow text: a function that returns a non-string fails the turn with the generic apology, never garbage", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const events = await turn({ selectionValue: "broken" });
  assert.match(texts(events)[0].content, /something went wrong/i);
});
