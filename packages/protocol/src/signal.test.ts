import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_SIGNAL_NAMES,
  MAX_SIGNAL_PAYLOAD_BYTES,
  SIGNAL_AUTH,
  SIGNAL_LOCALE,
  isBuiltinSignalName,
  isLocaleTag,
  signalProblem,
} from "./signal.js";

test("signal names: accepted and refused forms", () => {
  for (const name of ["sentix.locale", "cart.updated", "a", "Order:Paid", "user_logged-out", "a".repeat(64)]) {
    assert.equal(signalProblem(name, undefined), null, name);
  }
  for (const name of ["", "1abc", ".x", "has space", "emoji😀", "a".repeat(65), "x/y", 5, null, undefined]) {
    assert.equal(signalProblem(name, undefined), "invalid signal name", String(name));
  }
});

test("built-in names are exactly the reserved prefix", () => {
  assert.equal(isBuiltinSignalName("sentix.anything"), true);
  assert.equal(isBuiltinSignalName("sentix"), false);
  assert.equal(isBuiltinSignalName("my.sentix.x"), false);
  for (const name of BUILTIN_SIGNAL_NAMES) assert.equal(isBuiltinSignalName(name), true);
  assert.deepEqual([...BUILTIN_SIGNAL_NAMES], [SIGNAL_LOCALE, SIGNAL_AUTH]);
});

test("payloads: plain JSON is fine, absent is fine", () => {
  assert.equal(signalProblem("x", undefined), null);
  assert.equal(signalProblem("x", null), null);
  assert.equal(signalProblem("x", { a: 1, b: ["s", true, null], c: { d: 1.5 } }), null);
  assert.equal(signalProblem("x", "text"), null);
});

test("payloads: functions, symbols, bigints, undefined values, NaN and class instances are refused", () => {
  for (const bad of [() => 1, Symbol("s"), 10n, { a: undefined }, { n: Number.NaN }, { n: Infinity }, new Date(), new Map(), [undefined]]) {
    assert.match(String(signalProblem("x", bad)), /plain JSON/, String(bad));
  }
});

test("payloads: nesting deeper than 5 levels (and so any cycle) is refused", () => {
  assert.equal(signalProblem("x", { a: { b: { c: { d: { e: 1 } } } } }), null); // 5 nested containers, the deepest allowed
  assert.match(String(signalProblem("x", { a: { b: { c: { d: { e: { f: 1 } } } } } })), /nested at most 5/);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.match(String(signalProblem("x", cyclic)), /plain JSON/);
});

test("payloads: size is measured in UTF-8 bytes of the JSON", () => {
  const fits = "a".repeat(MAX_SIGNAL_PAYLOAD_BYTES - 2); // two quotes around it
  assert.equal(signalProblem("x", fits), null);
  assert.match(String(signalProblem("x", fits + "a")), /over the 4096 byte limit/);
  // Multi-byte characters count as their bytes, not as one.
  assert.match(String(signalProblem("x", "é".repeat(MAX_SIGNAL_PAYLOAD_BYTES / 2))), /byte limit/);
});

test("isLocaleTag accepts short BCP-47 style tags only", () => {
  for (const ok of ["en", "hi", "en-IN", "zh-Hant-TW", "pa-Guru-IN"]) assert.equal(isLocaleTag(ok), true, ok);
  for (const bad of ["", "e", "1en", "en_IN", "en IN", "x".repeat(36), 5, null, undefined, "<script>"]) assert.equal(isLocaleTag(bad), false, String(bad));
});
