import { test } from "node:test";
import assert from "node:assert/strict";
import { estimateTokens } from "./token-estimate.js";

test("estimateTokens: empty string is zero tokens", () => {
  assert.equal(estimateTokens(""), 0);
});

test("estimateTokens: rounds up to the nearest whole token", () => {
  assert.equal(estimateTokens("a"), 1);
  assert.equal(estimateTokens("abcd"), 1);
  assert.equal(estimateTokens("abcde"), 2);
});

test("estimateTokens: scales with length for long input", () => {
  const text = "a".repeat(8000);
  assert.equal(estimateTokens(text), 2000);
});
