import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDED_START_VALUE, type AnswerIssue, type ChatEvent } from "@sentix-ai/protocol";
import type { GuidedFlow, GuidedIssueDescriber, Store } from "@sentix-ai/types";
import { GuidedEngine, type GuidedTurnInput } from "./engine.js";
import { createBuiltinMatcher } from "./matcher.js";
import { resolveGuidedStrings } from "./strings.js";

/**
 * `describeIssue`: the host words the message of an answer that broke its question's own rules, per
 * turn, from the issue's stable code and its `limit`, so a translated flow stays translated when
 * the protocol's English message would otherwise show.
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

const flow: GuidedFlow = {
  start: "start",
  onUnmatched: "start",
  nodes: {
    start: {
      kind: "message",
      text: "Hi",
      options: [
        { label: "Describe", value: "describe", next: "describe" },
        { label: "Photos", value: "photos", next: "photos" },
        { label: "Place", value: "place", next: "place" },
      ],
    },
    describe: { kind: "ask", prompt: "Describe it", input: { validations: { minLength: 20 } }, save: "text", next: "start" },
    photos: { kind: "attach", prompt: "Photos", accept: "image", multiple: true, validations: { max: 2, maxSizeMB: 1 }, onFiles: async () => ({ next: "start" }) },
    place: { kind: "locate", prompt: "Where?", save: "place", next: "start" },
  },
};

function harness(describeIssue?: GuidedIssueDescriber) {
  const engine = new GuidedEngine({
    flow,
    store: new MemoryStore(),
    strings: resolveGuidedStrings(),
    matchIntent: createBuiltinMatcher(),
    conversationTtlSeconds: 1800,
    describeIssue,
  });
  let n = 0;
  return async (input: Partial<GuidedTurnInput<unknown>>): Promise<ChatEvent[]> => {
    const events: ChatEvent[] = [];
    await engine.handleTurn({ conversationId: "c1", turnId: `t${++n}`, text: "", ...input }, (e) => events.push(e));
    return events;
  };
}

const firstText = (events: ChatEvent[]): string => events.flatMap((e) => (e.type === "text" ? [e.content] : []))[0] ?? "";
const file = (size: number) => ({ filename: "a.png", mimeType: "image/png", size, data: new Uint8Array(0) });

/** A Hindi describer for the codes this test flow can hit. */
const hindi: GuidedIssueDescriber = (issue, { locale }) => {
  if (locale !== "hi") return undefined;
  switch (issue.code) {
    case "minLength":
      return `कम से कम ${issue.limit} अक्षर लिखें।`;
    case "max":
      return `अधिकतम ${issue.limit} फ़ाइलें।`;
    case "maxSizeMB":
      return `हर फ़ाइल ${issue.limit} MB से छोटी हो।`;
    case "required":
      return "यह ज़रूरी है।";
    default:
      return undefined;
  }
};

test("describeIssue: without a hook the default English wording is unchanged", async () => {
  const turn = harness();
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "describe" });
  assert.equal(firstText(await turn({ text: "short", locale: "hi" })), "Use at least 20 characters.");
});

test("describeIssue: a rule broken by an ask answer is worded by the host, with the rule's value", async () => {
  const turn = harness(hindi);
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "describe", locale: "hi" });
  assert.equal(firstText(await turn({ text: "short", locale: "hi" })), "कम से कम 20 अक्षर लिखें।");
});

test("describeIssue: returning undefined keeps the default for that turn or that code", async () => {
  const turn = harness(hindi);
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "describe" });
  assert.equal(firstText(await turn({ text: "short", locale: "en" })), "Use at least 20 characters.", "another language: default");
  const photos = await turn({ selectionValue: "photos", locale: "hi" });
  assert.ok(photos.length > 0);
});

test("describeIssue: file requests, including the two limits that otherwise use the engine's own strings", async () => {
  const turn = harness(hindi);
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "photos", locale: "hi" });
  assert.equal(firstText(await turn({ files: [file(10), file(10), file(10)], locale: "hi" })), "अधिकतम 2 फ़ाइलें।");
  assert.equal(firstText(await turn({ files: [file(2 * 1024 * 1024)], locale: "hi" })), "हर फ़ाइल 1 MB से छोटी हो।");
  // With no wording for the language, the engine's own strings still apply.
  assert.match(firstText(await turn({ files: [file(10), file(10), file(10)], locale: "en" })), /more files/);
});

test("describeIssue: a missing required answer and the location check go through the hook too", async () => {
  const turn = harness(hindi);
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "place", locale: "hi" });
  assert.equal(firstText(await turn({ text: "somewhere", locale: "hi" })), "यह ज़रूरी है।");
});

test("describeIssue: the hook is told the question that was asked, and the turn's context", async () => {
  const seen: Array<{ code: string; kind: string; locale?: string; limit?: unknown }> = [];
  const turn = harness((issue: AnswerIssue, ctx) => {
    seen.push({ code: issue.code, kind: ctx.block.kind, locale: ctx.locale, limit: issue.limit });
    return undefined;
  });
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "describe" });
  await turn({ text: "short", locale: "hi" });
  assert.deepEqual(seen, [{ code: "minLength", kind: "text_input", locale: "hi", limit: 20 }]);
});

test("describeIssue: an async hook works, and one that throws falls back to the default and is logged", async () => {
  const asyncTurn = harness(async (issue) => (issue.code === "minLength" ? "async wording" : undefined));
  await asyncTurn({ selectionValue: GUIDED_START_VALUE });
  await asyncTurn({ selectionValue: "describe" });
  assert.equal(firstText(await asyncTurn({ text: "short" })), "async wording");

  const throwing = harness(() => {
    throw new Error("lookup failed");
  });
  await throwing({ selectionValue: GUIDED_START_VALUE });
  await throwing({ selectionValue: "describe" });
  const original = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    assert.equal(firstText(await throwing({ text: "short" })), "Use at least 20 characters.");
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
});
