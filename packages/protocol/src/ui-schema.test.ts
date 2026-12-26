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

test("isUiBlock: location_request needs a label, and `required` must be a boolean", () => {
  assert.equal(isUiBlock({ kind: "location_request", label: "Where are you?" }), true);
  assert.equal(isUiBlock({ kind: "location_request", label: "Where are you?", required: false }), true);
  assert.equal(isUiBlock({ kind: "location_request" }), false);
  assert.equal(isUiBlock({ kind: "location_request", label: "x", required: "no" }), false);
});

test("isUiBlock: a form needs fields, a flowId, or both", () => {
  const field = { key: "name", kind: "text_input", label: "Name" };
  assert.equal(isUiBlock({ kind: "form", label: "Details", fields: [field] }), true);
  assert.equal(isUiBlock({ kind: "form", label: "Details", flowId: "123" }), true);
  assert.equal(isUiBlock({ kind: "form", label: "Details", flowId: "123", fields: [field], cta: "Open", required: false }), true);
  assert.equal(isUiBlock({ kind: "form", label: "Details" }), false);
  assert.equal(isUiBlock({ kind: "form", label: "Details", fields: [] }), false);
  assert.equal(isUiBlock({ kind: "form", label: "Details", flowId: "" }), false);
  assert.equal(isUiBlock({ kind: "form", fields: [field] }), false);
  assert.equal(isUiBlock({ kind: "form", label: "Details", fields: [field], cta: 5 }), false);
});

test("isUiBlock: form fields need a unique identifier key, a plain question kind and a valid block", () => {
  const ok = { kind: "text_input", label: "Name" };
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ ...ok }] }), false, "no key");
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ ...ok, key: "1st" }] }), false, "key must start with a letter");
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ ...ok, key: "first name" }] }), false, "key must be an identifier");
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ ...ok, key: "a" }, { ...ok, key: "a" }] }), false, "keys are unique");
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ kind: "location_request", label: "Where", key: "a" }] }), false, "only text_input and options");
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ kind: "text_input", key: "a" }] }), false, "the field must be a valid block");
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: [{ ...ok, key: "a", validations: { pattern: "(" } }] }), false, "a bad pattern is caught");
  const tooMany = Array.from({ length: 31 }, (_, i) => ({ ...ok, key: `f${i}` }));
  assert.equal(isUiBlock({ kind: "form", label: "x", fields: tooMany }), false, "at most 30 fields");
});

test("isUiBlock: an unknown kind still passes (forward compatibility)", () => {
  assert.equal(isUiBlock({ kind: "carousel_v9", anything: 1 }), true);
});

test("isUiBlock: every question block accepts an optional string hint, rejects a non-string one", () => {
  const blocks: Array<Record<string, unknown>> = [
    { kind: "text_input", label: "Name" },
    { kind: "options", label: "Pick", options: [{ label: "A", value: "a" }] },
    { kind: "attachment_request", label: "File", accept: "pdf" },
    { kind: "location_request", label: "Where?" },
    { kind: "form", label: "Visit", fields: [{ key: "n", kind: "text_input", label: "Name", hint: "As on your ID" }] },
  ];
  for (const block of blocks) {
    assert.equal(isUiBlock(block), true, `${String(block.kind)} without a hint`);
    assert.equal(isUiBlock({ ...block, hint: "Muted note" }), true, `${String(block.kind)} with a hint`);
    assert.equal(isUiBlock({ ...block, hint: 5 }), false, `${String(block.kind)} with a numeric hint`);
  }
  // A form field's own hint is checked as the block it is.
  assert.equal(
    isUiBlock({ kind: "form", label: "Visit", fields: [{ key: "n", kind: "text_input", label: "Name", hint: 1 }] }),
    false,
  );
});

test("isUiBlock: a text defaultValue must pass the block's own rules; a blank one is no default", () => {
  const pin = { kind: "text_input", label: "Pincode", validations: { pattern: "[0-9]{6}" } };
  assert.equal(isUiBlock({ ...pin, defaultValue: "560001" }), true);
  assert.equal(isUiBlock({ ...pin, defaultValue: "56" }), false);
  assert.equal(isUiBlock({ ...pin, defaultValue: "" }), true);
  assert.equal(isUiBlock({ kind: "text_input", label: "Qty", inputType: "number", validations: { min: 1, max: 5 }, defaultValue: 9 }), false);
  assert.equal(isUiBlock({ kind: "text_input", label: "Qty", inputType: "number", validations: { min: 1, max: 5 }, defaultValue: 3 }), true);
  assert.equal(isUiBlock({ kind: "text_input", label: "Mail", inputType: "email", defaultValue: "not-an-email" }), false);
  // A default inside a form field is held to the same rule.
  assert.equal(isUiBlock({ kind: "form", label: "F", fields: [{ key: "p", ...pin, defaultValue: "1" }] }), false);
});

test("isUiBlock: an options default is one value for a single choice and within max for a multiple one", () => {
  const options = [
    { label: "A", value: "a" },
    { label: "B", value: "b" },
    { label: "C", value: "c" },
  ];
  assert.equal(isUiBlock({ kind: "options", label: "x", options, defaultValue: ["a"] }), false);
  assert.equal(isUiBlock({ kind: "options", label: "x", options, defaultValue: "a" }), true);
  const multiple = { kind: "options", label: "x", options, multiple: true, validations: { min: 2, max: 2 } };
  assert.equal(isUiBlock({ ...multiple, defaultValue: ["a", "b", "c"] }), false);
  // Fewer than `min` is a fine starting point: the visitor adds more.
  assert.equal(isUiBlock({ ...multiple, defaultValue: ["a"] }), true);
});
