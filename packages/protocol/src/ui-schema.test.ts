import { test } from "node:test";
import assert from "node:assert/strict";
import { isUiBlock } from "./ui-schema.js";

test("isUiBlock: options accepts an optional string description, rejects a non-string one", () => {
  const base = { kind: "options", label: "Pick" };
  assert.equal(isUiBlock({ ...base, options: [{ label: "A", value: "a" }] }), true);
  assert.equal(isUiBlock({ ...base, options: [{ label: "A", value: "a", description: "first" }] }), true);
  assert.equal(isUiBlock({ ...base, options: [{ label: "A", value: "a", description: 5 }] }), false);
});

test("isUiBlock: link_button requires a label and a non-empty url", () => {
  assert.equal(isUiBlock({ kind: "link_button", label: "Log in", url: "https://example.com/login" }), true);
  assert.equal(isUiBlock({ kind: "link_button", label: "Log in", url: "/login", newTab: false }), true);
  assert.equal(isUiBlock({ kind: "link_button", label: "Log in", url: "" }), false);
  assert.equal(isUiBlock({ kind: "link_button", url: "https://example.com" }), false);
});

test("isUiBlock: attachment_request accepts a well-formed combine, rejects a malformed one", () => {
  const base = { kind: "attachment_request", label: "Photos", accept: "image" };
  assert.equal(isUiBlock(base), true);
  assert.equal(isUiBlock({ ...base, combine: { maxFiles: 3, format: "webp", direction: "horizontal" } }), true);
  assert.equal(isUiBlock({ ...base, combine: { maxFiles: 0 } }), false);
  assert.equal(isUiBlock({ ...base, combine: { format: "webp" } }), false);
  assert.equal(isUiBlock({ ...base, combine: "yes" }), false);
});

test("isUiBlock: an unknown kind still passes (forward compatibility)", () => {
  assert.equal(isUiBlock({ kind: "carousel_v9", anything: 1 }), true);
});
