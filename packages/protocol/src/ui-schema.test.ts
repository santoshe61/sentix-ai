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

test("isUiBlock: options checks display, searchable, required and that a default is an offered value", () => {
  const base = { kind: "options", label: "City", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] };
  assert.equal(isUiBlock({ ...base, display: "select", searchable: true, multiple: true, required: false }), true);
  assert.equal(isUiBlock({ ...base, display: "radio" }), false);
  assert.equal(isUiBlock({ ...base, searchable: "yes" }), false);
  assert.equal(isUiBlock({ ...base, defaultValue: "a" }), true);
  assert.equal(isUiBlock({ ...base, multiple: true, defaultValue: ["a", "b"] }), true);
  assert.equal(isUiBlock({ ...base, defaultValue: "zzz" }), false);
  assert.equal(isUiBlock({ ...base, defaultValue: ["a", "zzz"] }), false);
});

test("isUiBlock: validations must be an object of correctly typed keys with a compilable pattern", () => {
  const base = { kind: "text_input", label: "Pincode" };
  assert.equal(isUiBlock({ ...base, validations: { pattern: "^[0-9]{6}$", minLength: 6, maxLength: 6 } }), true);
  assert.equal(isUiBlock({ ...base, validations: { min: "2026-01-01", max: "2026-12-31" } }), true);
  assert.equal(isUiBlock({ ...base, validations: { pattern: "([" } }), false);
  assert.equal(isUiBlock({ ...base, validations: { minLength: "6" } }), false);
  assert.equal(isUiBlock({ ...base, validations: "none" }), false);
  assert.equal(isUiBlock({ ...base, required: "yes" }), false);
});

test("isUiBlock: the old flat rule fields are refused so an unmigrated author notices", () => {
  assert.equal(isUiBlock({ kind: "text_input", label: "Age", min: 18 }), false);
  assert.equal(isUiBlock({ kind: "text_input", label: "Pin", pattern: "^[0-9]{6}$" }), false);
  assert.equal(isUiBlock({ kind: "attachment_request", label: "Photos", accept: "image", maxFiles: 3 }), false);
  assert.equal(isUiBlock({ kind: "attachment_request", label: "Photos", accept: "image", maxSizeMB: 5 }), false);
  assert.equal(isUiBlock({ kind: "attachment_request", label: "Photos", accept: "image", validations: { max: 3, maxSizeMB: 5 } }), true);
});

test("isUiBlock: link_button display is button or text", () => {
  const base = { kind: "link_button", label: "Log in", url: "/login" };
  assert.equal(isUiBlock({ ...base, display: "text" }), true);
  assert.equal(isUiBlock({ ...base, display: "button" }), true);
  assert.equal(isUiBlock({ ...base, display: "pill" }), false);
});

test("isUiBlock: an unknown kind still passes (forward compatibility)", () => {
  assert.equal(isUiBlock({ kind: "carousel_v9", anything: 1 }), true);
});
