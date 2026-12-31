import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDED_START_VALUE, MAX_MEDIA_PER_RESULT, type ChatEvent } from "@sentix-ai/protocol";
import type { GuidedFlow, Store } from "@sentix-ai/types";
import { GuidedEngine, type GuidedTurnInput } from "./engine.js";
import { createBuiltinMatcher } from "./matcher.js";
import { resolveGuidedStrings } from "./strings.js";
import { validateFlow } from "./validate-flow.js";

/**
 * Pictures and videos in a guided flow: shown after a message node's text and before its options,
 * also from an action's result; a bad block costs the picture (its fallback text is sent), never
 * the conversation.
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

const PIC = (n: number) => ({ type: "image" as const, url: `https://example.com/p${n}.jpg`, caption: `Picture ${n}` });

const flow: GuidedFlow = {
  start: "start",
  onUnmatched: "start",
  nodes: {
    start: {
      kind: "message",
      text: "Is this your product?",
      media: [PIC(1), PIC(2), { type: "video", url: "https://example.com/tour.mp4", poster: "https://example.com/poster.jpg" }],
      options: [
        { label: "Computed", value: "computed", next: "computed" },
        { label: "Broken", value: "broken", next: "broken" },
        { label: "Action", value: "action", next: "action" },
        { label: "Too many", value: "many", next: "many" },
      ],
    },
    computed: {
      kind: "message",
      text: (ctx) => `Hello ${ctx.locale ?? "there"}`,
      media: async (ctx) => [{ type: "image", url: `https://example.com/${ctx.locale ?? "en"}.jpg` }],
      options: [{ label: "Back", value: "back", next: "start" }],
    },
    broken: {
      kind: "message",
      text: "Look:",
      media: [
        { type: "image", url: "http://example.com/insecure.jpg", fallback: "See https://example.com/insecure.jpg" },
        { type: "image", url: "javascript:alert(1)", caption: "Caption only" },
        { type: "image", url: "https://user:pw@example.com/a.jpg" },
        PIC(3),
      ],
      options: [{ label: "Back", value: "back", next: "start" }],
    },
    action: {
      kind: "action",
      run: async () => ({ messages: ["Here you go."], media: [PIC(4)], options: [{ label: "Back", value: "back", next: "start" }] }),
    },
    many: {
      kind: "message",
      text: "Many",
      media: async () => Array.from({ length: MAX_MEDIA_PER_RESULT + 3 }, (_, i) => PIC(i)),
      options: [{ label: "Back", value: "back", next: "start" }],
    },
  },
};

function harness(extra: { legacyMediaFallback?: boolean } = {}) {
  const engine = new GuidedEngine({
    flow,
    ...extra,
    store: new MemoryStore(),
    strings: resolveGuidedStrings(),
    matchIntent: createBuiltinMatcher(),
    conversationTtlSeconds: 1800,
  });
  let n = 0;
  return async (input: Partial<GuidedTurnInput<unknown>>): Promise<ChatEvent[]> => {
    const events: ChatEvent[] = [];
    await engine.handleTurn({ conversationId: "c1", turnId: `t${++n}`, text: "", ...input }, (e) => events.push(e));
    return events;
  };
}

/** The order of events as short words: text, media (type), options. */
const shape = (events: ChatEvent[]): string[] =>
  events.flatMap((e) => {
    if (e.type === "text") return [`text:${e.content}`];
    if (e.type === "ui") return [e.block.kind === "media" ? `media:${(e.block as { type: string }).type}` : e.block.kind];
    return [];
  });

const quiet = async <T>(fn: () => Promise<T>): Promise<{ result: T; warnings: string[] }> => {
  const original = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
  try {
    return { result: await fn(), warnings };
  } finally {
    console.warn = original;
  }
};

test("media: shown after the text and before the options, in order", async () => {
  const turn = harness();
  const events = await turn({ selectionValue: GUIDED_START_VALUE });
  assert.deepEqual(shape(events), ["text:Is this your product?", "media:image", "media:image", "media:video", "options"]);
  const blocks = events.flatMap((e) => (e.type === "ui" && e.block.kind === "media" ? [e.block as unknown as Record<string, unknown>] : []));
  assert.equal(blocks[0].url, "https://example.com/p1.jpg");
  assert.equal(blocks[0].caption, "Picture 1");
  assert.equal(blocks[2].poster, "https://example.com/poster.jpg");
});

test("media: a function is called for the turn, with its context", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const events = await turn({ selectionValue: "computed", locale: "hi" });
  const media = events.find((e) => e.type === "ui" && e.block.kind === "media");
  assert.equal((media?.type === "ui" ? (media.block as unknown as { url: string }).url : ""), "https://example.com/hi.jpg");
});

test("media: a bad block is replaced by its fallback text (or caption), the good ones still show, nothing throws", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const { result: events, warnings } = await quiet(() => turn({ selectionValue: "broken" }));
  assert.deepEqual(shape(events), [
    "text:Look:",
    "text:See https://example.com/insecure.jpg",
    "text:Caption only",
    "media:image",
    "options",
  ]);
  assert.equal(warnings.length, 3, "each refused block is logged once");
});

test("media: an action's result can show media after its messages, before its options", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const events = await turn({ selectionValue: "action" });
  assert.deepEqual(shape(events), ["text:Here you go.", "media:image", "options"]);
});

test("media: no more than the cap per result", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const { result: events, warnings } = await quiet(() => turn({ selectionValue: "many" }));
  assert.equal(events.filter((e) => e.type === "ui" && e.block.kind === "media").length, MAX_MEDIA_PER_RESULT);
  assert.equal(warnings.length, 1);
});

test("validateFlow: static media with a bad url, or too many blocks, fails at boot; a function is allowed", () => {
  const base = (media: unknown): GuidedFlow =>
    ({ start: "s", onUnmatched: "s", nodes: { s: { kind: "message", text: "x", media, options: [{ label: "A", value: "a", next: "s" }] } } }) as GuidedFlow;
  assert.doesNotThrow(() => validateFlow(base([PIC(1)])));
  assert.doesNotThrow(() => validateFlow(base(async () => [])));
  assert.throws(() => validateFlow(base([{ type: "image", url: "http://example.com/a.jpg" }])), /media\[0\]/);
  assert.throws(() => validateFlow(base([{ type: "audio", url: "https://example.com/a.mp3" }])), /media\[0\]/);
  assert.throws(() => validateFlow(base(Array.from({ length: MAX_MEDIA_PER_RESULT + 1 }, (_, i) => PIC(i)))), /at most/);
  assert.throws(() => validateFlow(base("nope")), /media must be/);
});

test("legacyMediaFallback: off by default, a client that cannot draw media gets only the block", async () => {
  const events = await harness()({ selectionValue: GUIDED_START_VALUE });
  assert.deepEqual(shape(events), ["text:Is this your product?", "media:image", "media:image", "media:video", "options"]);
});

test("legacyMediaFallback: on, a client that did not list media also gets caption and address as text", async () => {
  const events = await harness({ legacyMediaFallback: true })({ selectionValue: GUIDED_START_VALUE });
  assert.deepEqual(shape(events), [
    "text:Is this your product?",
    "media:image", "text:Picture 1\nhttps://example.com/p1.jpg",
    "media:image", "text:Picture 2\nhttps://example.com/p2.jpg",
    "media:video", "text:https://example.com/tour.mp4",
    "options",
  ]);
});

test("legacyMediaFallback: on, a client that listed media gets no extra text", async () => {
  const events = await harness({ legacyMediaFallback: true })({ selectionValue: GUIDED_START_VALUE, uiKinds: ["media"] });
  assert.deepEqual(shape(events), ["text:Is this your product?", "media:image", "media:image", "media:video", "options"]);
});
