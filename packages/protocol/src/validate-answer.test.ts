import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAnswer, effectiveTextValidations, MAX_ANSWER_LENGTH } from "./validate-answer.js";
import type { AttachmentRequestBlock, OptionsBlock, TextInputBlock } from "./ui-schema.js";

/** Shorthand: the rule code a failing answer reports, or `null` when it passes. */
function code(block: TextInputBlock | OptionsBlock | AttachmentRequestBlock, value: unknown): string | null {
  return validateAnswer(block, value)?.code ?? null;
}

const text = (extra: Partial<TextInputBlock> = {}): TextInputBlock => ({ kind: "text_input", label: "Q", ...extra });

test("text: required by default, blank counts as no answer, required:false lets it through", () => {
  assert.equal(code(text(), ""), "required");
  assert.equal(code(text(), "   "), "required");
  assert.equal(code(text(), undefined), "required");
  assert.equal(code(text({ required: false }), ""), null);
  assert.equal(code(text(), "hello"), null);
});

test("text: pattern must match the whole answer, not part of it", () => {
  const block = text({ validations: { pattern: "[0-9]{6}" } });
  assert.equal(code(block, "560001"), null);
  assert.equal(code(block, "560001x"), "pattern");
  assert.equal(code(block, "x560001"), "pattern");
});

test("text: an uncompilable pattern is skipped instead of blocking every visitor", () => {
  assert.equal(code(text({ validations: { pattern: "([" } }), "anything"), null);
});

test("text: minLength and maxLength", () => {
  const block = text({ validations: { minLength: 3, maxLength: 5 } });
  assert.equal(code(block, "ab"), "minLength");
  assert.equal(code(block, "abcdef"), "maxLength");
  assert.equal(code(block, "abcd"), null);
});

test("text: an over-long answer is refused before any pattern runs on it", () => {
  assert.equal(code(text({ validations: { pattern: ".*" } }), "a".repeat(MAX_ANSWER_LENGTH + 1)), "maxLength");
});

test("number: type, min, max and step counted from min", () => {
  const block = text({ inputType: "number", validations: { min: 10, max: 20, step: 5 } });
  assert.equal(code(block, "abc"), "type");
  assert.equal(code(block, 5), "min");
  assert.equal(code(block, 25), "max");
  assert.equal(code(block, 12), "step");
  assert.equal(code(block, 15), null);
  assert.equal(code(block, "15"), null);
  assert.equal(code(block, Number.NaN), "type");
});

test("number: a decimal step is not rejected by floating point error", () => {
  assert.equal(code(text({ inputType: "number", validations: { step: 0.1 } }), 0.3), null);
});

test("date: shape and ISO min/max", () => {
  const block = text({ inputType: "date", validations: { min: "2026-01-01", max: "2026-12-31" } });
  assert.equal(code(block, "tomorrow"), "type");
  assert.equal(code(block, "2025-12-31"), "min");
  assert.equal(code(block, "2027-01-01"), "max");
  assert.equal(code(block, "2026-06-15"), null);
});

test("email and mobile use built-in patterns, and an author pattern wins", () => {
  assert.equal(code(text({ inputType: "email" }), "ss@ss"), "pattern");
  assert.equal(code(text({ inputType: "email" }), "a@b.co"), null);
  assert.equal(code(text({ inputType: "mobile" }), "5876543210"), "pattern");
  assert.equal(code(text({ inputType: "mobile" }), "9876543210"), null);
  assert.equal(code(text({ inputType: "mobile" }), "98765"), "minLength");
  assert.equal(code(text({ inputType: "email", validations: { pattern: ".+@corp\\.com" } }), "a@b.co"), "pattern");
});

test("tel: the code and the number are checked separately", () => {
  const block = text({ inputType: "tel" });
  assert.equal(code(block, "+91 9876543210"), null);
  assert.equal(code(block, "+91234567 9876543210"), "pattern");
  assert.equal(code(block, "+91 12"), "pattern");
});

test("url must state a scheme by the time it reaches a server", () => {
  assert.equal(code(text({ inputType: "url" }), "abc.com"), "type");
  assert.equal(code(text({ inputType: "url" }), "https://abc.com"), null);
});

test("effectiveTextValidations merges defaults but never overrides the author", () => {
  assert.equal(effectiveTextValidations("mobile").maxLength, 10);
  assert.equal(effectiveTextValidations("mobile", { maxLength: 12 }).maxLength, 12);
  const own = { pattern: "x" };
  assert.equal(effectiveTextValidations("email", own).pattern, "x");
  assert.deepEqual(own, { pattern: "x" }); // the input is left untouched
});

const options = (extra: Partial<OptionsBlock> = {}): OptionsBlock => ({
  kind: "options",
  label: "Pick",
  options: [
    { label: "A", value: "a" },
    { label: "B", value: "b" },
    { label: "C", value: "c" },
  ],
  ...extra,
});

test("options: single pick must be an offered value", () => {
  assert.equal(code(options(), "a"), null);
  assert.equal(code(options(), "zzz"), "option");
  assert.equal(code(options(), ""), "required");
  assert.equal(code(options({ required: false }), undefined), null);
});

test("options: an array is only a legal answer to a multiple block", () => {
  assert.equal(code(options(), ["a", "b"]), "type");
  assert.equal(code(options({ multiple: true }), ["a", "b"]), null);
  assert.equal(code(options({ multiple: true }), []), "required");
  assert.equal(code(options({ multiple: true }), ["a", "zzz"]), "option");
  assert.equal(code(options({ multiple: true }), ["a", "a"]), "option");
  assert.equal(code(options({ multiple: true }), [1, 2]), "type");
});

test("options: min and max count the picks of a multiple block", () => {
  const block = options({ multiple: true, validations: { min: 2, max: 2 } });
  assert.equal(code(block, ["a"]), "min");
  assert.equal(code(block, ["a", "b", "c"]), "max");
  assert.equal(code(block, ["a", "b"]), null);
});

const upload = (extra: Partial<AttachmentRequestBlock> = {}): AttachmentRequestBlock => ({
  kind: "attachment_request",
  label: "Photos",
  accept: "image",
  ...extra,
});

test("upload: required, count and per-file size", () => {
  assert.equal(code(upload(), []), "required");
  assert.equal(code(upload({ required: false }), []), null);
  assert.equal(code(upload(), [{ size: 10 }]), null);
  // Without `multiple` exactly one file is accepted, whatever max says.
  assert.equal(code(upload({ validations: { max: 5 } }), [{ size: 1 }, { size: 1 }]), "max");
  const many = upload({ multiple: true, validations: { min: 2, max: 3, maxSizeMB: 1 } });
  assert.equal(code(many, [{ size: 1 }]), "min");
  assert.equal(code(many, [{ size: 1 }, { size: 1 }, { size: 1 }, { size: 1 }]), "max");
  assert.equal(code(many, [{ size: 1 }, { size: 2 * 1024 * 1024 }]), "maxSizeMB");
  assert.equal(code(many, [{ size: 1 }, { size: 1024 }]), null);
  assert.equal(code(many, "not files"), "type");
});

test("a block that asks nothing is always valid", () => {
  assert.equal(validateAnswer({ kind: "link_button", label: "Go", url: "/x" }, undefined), null);
  assert.equal(validateAnswer({ kind: "carousel_v9" }, "anything"), null);
});
