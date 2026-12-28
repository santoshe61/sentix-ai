import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_SIGNALS_PER_RESULT, toSignalEvents } from "./signals.js";

/** Silences and records `console.warn` while `fn` runs. */
function withWarnings(fn: () => void): string[] {
  const original = console.warn;
  const lines: string[] = [];
  console.warn = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    fn();
  } finally {
    console.warn = original;
  }
  return lines;
}

test("toSignalEvents: valid signals become events in order, payload kept only when present", () => {
  assert.deepEqual(
    toSignalEvents([{ name: "sentix.locale", payload: { locale: "hi" } }, { name: "ping" }], "flow"),
    [{ type: "signal", name: "sentix.locale", payload: { locale: "hi" } }, { type: "signal", name: "ping" }],
  );
});

test("toSignalEvents: nothing declared means nothing sent, and no warning", () => {
  const lines = withWarnings(() => {
    assert.deepEqual(toSignalEvents(undefined, "flow"), []);
    assert.deepEqual(toSignalEvents(null, "flow"), []);
    assert.deepEqual(toSignalEvents([], "flow"), []);
  });
  assert.deepEqual(lines, []);
});

test("toSignalEvents: a bad entry is dropped and logged, the good ones still go", () => {
  const lines = withWarnings(() => {
    const out = toSignalEvents([{ name: "bad name" }, { name: "ok" }, null, { name: "x", payload: () => 1 }, "str"], "tool lookup");
    assert.deepEqual(out, [{ type: "signal", name: "ok" }]);
  });
  assert.equal(lines.length, 4);
  assert.ok(lines.every((line) => line.includes("tool lookup")));
});

test("toSignalEvents: a non-array value is ignored with a warning", () => {
  const lines = withWarnings(() => assert.deepEqual(toSignalEvents({ name: "x" }, "flow"), []));
  assert.equal(lines.length, 1);
});

test("toSignalEvents: no more than the cap per result", () => {
  const many = Array.from({ length: MAX_SIGNALS_PER_RESULT + 5 }, (_, i) => ({ name: `n${i}` }));
  let out: unknown[] = [];
  const lines = withWarnings(() => {
    out = toSignalEvents(many, "flow");
  });
  assert.equal(out.length, MAX_SIGNALS_PER_RESULT);
  assert.equal(lines.length, 1);
});

test("hasToken: only a real value counts as a presented credential", async () => {
  const { hasToken } = await import("./signals.js");
  for (const token of ["abc", { a: 1 }, 0, false]) assert.equal(hasToken(token), true, String(token));
  for (const token of [undefined, null, ""]) assert.equal(hasToken(token), false, String(token));
});

test("tokenRejectedSignal: the built-in sign-out", async () => {
  const { tokenRejectedSignal } = await import("./signals.js");
  assert.deepEqual(tokenRejectedSignal(), { type: "signal", name: "sentix.auth", payload: { isAuth: false } });
});
