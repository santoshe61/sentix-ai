import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { deepMerge } from "./config.js";

/**
 * Covers `deepMerge` — the hand-written recursive merge backing both the initial
 * `DEFAULT_CONFIG` + customer `configOptions` merge and `chatbot.init(configOverride)`'s
 * documented deepmerge behavior (see `config.ts`'s own doc comment for why this is hand-written
 * rather than a package). Its documented semantics — `undefined` leaves the base value alone,
 * everything else (including falsy values) overrides it, nested plain objects merge but arrays
 * replace wholesale — are exactly the properties a customer's `configOptions` object depends on,
 * so they're worth pinning down explicitly.
 */
describe("deepMerge", () => {
  it("merges nested plain objects recursively rather than replacing the whole subtree", () => {
    const base = { appearance: { theme: "light", primaryColor: "#000" } };
    // `Partial<T>` only makes deepMerge's *top-level* keys optional (same shallow-Partial
    // limitation `mergeConfig` already works around with its own cast, see config.ts) — the
    // runtime behavior being tested here is deliberately looser than that, so the override is
    // cast rather than fully spelled out.
    const merged = deepMerge(base, { appearance: { theme: "dark" } } as Partial<typeof base>);
    assert.deepEqual(merged, { appearance: { theme: "dark", primaryColor: "#000" } });
    // base is left untouched.
    assert.deepEqual(base, { appearance: { theme: "light", primaryColor: "#000" } });
  });

  it("undefined in the override leaves the base value untouched", () => {
    const base = { a: 1, b: 2 };
    const merged = deepMerge(base, { a: undefined, b: 3 });
    assert.deepEqual(merged, { a: 1, b: 3 });
  });

  it("explicit false/null/empty-string in the override DOES override the base value", () => {
    const base = { flag: true, name: "x", count: 5 };
    const merged = deepMerge(base, { flag: false, name: "", count: 0 });
    assert.deepEqual(merged, { flag: false, name: "", count: 0 });
  });

  it("arrays are replaced wholesale, never merged element-wise", () => {
    const base = { list: [1, 2, 3] };
    const merged = deepMerge(base, { list: [9] });
    assert.deepEqual(merged, { list: [9] });
  });

  it("a key present only in the override is added to the result", () => {
    const base: Record<string, unknown> = { a: 1 };
    const merged = deepMerge(base, { b: 2 });
    assert.deepEqual(merged, { a: 1, b: 2 });
  });
});
