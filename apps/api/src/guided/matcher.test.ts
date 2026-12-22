import { test } from "node:test";
import assert from "node:assert/strict";
import type { IntentCandidate } from "@sentix-ai/types";
import { boundedEditDistance, createBuiltinMatcher, normalizeText } from "./matcher.js";

const candidates: IntentCandidate[] = [
  { value: "bill", label: "Pay my bill", phrases: ["payment", "invoice"] },
  { value: "password", label: "Reset password", phrases: ["forgot password", "login problem"] },
  { value: "plan", label: "Change my plan", phrases: ["upgrade", "downgrade"] },
];
const ctx = { nodeId: "start" };

test("normalizeText: lower-cases, strips accents and punctuation, collapses spaces", () => {
  assert.equal(normalizeText("  Café!!  Ménu,  "), "cafe menu");
});

test("boundedEditDistance: counts a transposition as one edit and gives up past the limit", () => {
  assert.equal(boundedEditDistance("password", "pasword", 2), 1);
  assert.equal(boundedEditDistance("password", "passwrod", 2), 1);
  assert.equal(boundedEditDistance("password", "banana", 2), 3);
});

test("matcher: an exact label matches, reported as a phrase match", () => {
  const match = createBuiltinMatcher()("pay my bill", candidates, ctx);
  assert.equal(match?.value, "bill");
  assert.equal(match?.method, "phrase");
});

test("matcher: a keyword inside a long sentence matches", () => {
  const match = createBuiltinMatcher()("hi, I would like to know about my invoice please", candidates, ctx);
  assert.equal(match?.value, "bill");
});

test("matcher: a typo still matches, reported as fuzzy", () => {
  const match = createBuiltinMatcher()("rest pasword", candidates, ctx);
  assert.equal(match?.value, "password");
  assert.equal(match?.method, "fuzzy");
});

test("matcher: plurals match their singular", () => {
  const match = createBuiltinMatcher()("upgrades", candidates, ctx);
  assert.equal(match?.value, "plan");
});

test("matcher: unrelated text matches nothing", () => {
  assert.equal(createBuiltinMatcher()("what is the weather today", candidates, ctx), null);
});

test("matcher: text in another script falls to no match", () => {
  assert.equal(createBuiltinMatcher()("मेरा बिल कैसे भरें", candidates, ctx), null);
  assert.equal(createBuiltinMatcher()("请帮我重置密码", candidates, ctx), null);
});

test("matcher: empty and stop-word-only text match nothing", () => {
  const matcher = createBuiltinMatcher();
  assert.equal(matcher("", candidates, ctx), null);
  assert.equal(matcher("i want to", candidates, ctx), null);
});

test("matcher: a tie within the margin reports the top alternatives", () => {
  const tied: IntentCandidate[] = [
    { value: "a", label: "Billing questions", phrases: [] },
    { value: "b", label: "Billing address", phrases: [] },
    { value: "c", label: "Shipping", phrases: [] },
  ];
  const match = createBuiltinMatcher()("billing", tied, ctx);
  assert.ok(match);
  assert.deepEqual(
    match.alternatives?.map((c) => c.value),
    ["a", "b"],
  );
});

test("matcher: a clear winner has no alternatives", () => {
  const match = createBuiltinMatcher()("pay my bill", candidates, ctx);
  assert.equal(match?.alternatives, undefined);
});

test("matcher: the threshold is configurable", () => {
  // With suggestions off, a text below the bar is simply not understood.
  const strict = createBuiltinMatcher({ threshold: 0.99, suggestThreshold: 1 });
  assert.equal(strict("rest pasword", candidates, ctx), null);
});

/** A menu like the sample shop's: the text below only shares one of the label's two words. */
const shopCandidates: IntentCandidate[] = [
  { value: "products", label: "Browse products", phrases: [] },
  { value: "orders", label: "My orders", phrases: [] },
  { value: "callback", label: "Call me back", phrases: [] },
];

test("matcher: a partial match below the bar is a tentative guess, never a confident answer", () => {
  const match = createBuiltinMatcher()("show me your products", shopCandidates, ctx);
  assert.equal(match?.tentative, true);
  assert.equal(match?.value, "products");
  assert.deepEqual(match?.alternatives?.map((c) => c.value), ["products"]);
});

test("matcher: several weak candidates are all offered, best first, at most maxAlternatives", () => {
  const weak: IntentCandidate[] = [
    { value: "a", label: "Billing address", phrases: [] },
    { value: "b", label: "Billing history", phrases: [] },
    { value: "c", label: "Shipping address", phrases: [] },
    { value: "d", label: "Contact us", phrases: [] },
  ];
  const match = createBuiltinMatcher({ maxAlternatives: 2 })("where do I see my billing details here", weak, ctx);
  assert.equal(match?.tentative, true);
  assert.equal(match?.alternatives?.length, 2);
  assert.ok(match?.alternatives?.every((c) => c.value === "a" || c.value === "b"));
});

test("matcher: the strict bar is unchanged, a confident match carries no tentative flag", () => {
  const match = createBuiltinMatcher()("products", shopCandidates, ctx);
  assert.equal(match?.value, "products");
  assert.equal(match?.tentative, undefined);
});

test("matcher: text that shares nothing with any candidate is still no match", () => {
  assert.equal(createBuiltinMatcher()("what is the weather like", shopCandidates, ctx), null);
});

test("matcher: suggestThreshold is configurable, and at or above the threshold it turns suggestions off", () => {
  assert.equal(createBuiltinMatcher({ suggestThreshold: 0.6 })("show me your products", shopCandidates, ctx), null);
  assert.equal(createBuiltinMatcher({ suggestThreshold: 0.45 })("show me your products", shopCandidates, ctx), null);
  assert.equal(createBuiltinMatcher({ suggestThreshold: 0.2 })("show me your products", shopCandidates, ctx)?.tentative, true);
});

test("matcher: a candidate's phrases route to it", () => {
  const match = createBuiltinMatcher()("I forgot my password", candidates, ctx);
  assert.equal(match?.value, "password");
});
