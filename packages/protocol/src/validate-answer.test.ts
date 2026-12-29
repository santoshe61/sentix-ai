import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAnswer, effectiveTextValidations, isFormAnswer, isLocationAnswer, MAX_ANSWER_LENGTH } from "./validate-answer.js";
import { MAX_LOCATION_TEXT_LENGTH, type AttachmentRequestBlock, type FormBlock, type LocationRequestBlock, type OptionsBlock, type TextInputBlock } from "./ui-schema.js";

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

test("location_request: a good place passes, a missing one follows `required`", () => {
  const block: LocationRequestBlock = { kind: "location_request", label: "Where are you?" };
  assert.equal(validateAnswer(block, { latitude: 12.97, longitude: 77.59 }), null);
  assert.equal(validateAnswer(block, { latitude: -90, longitude: 180, name: "Pole", address: "Nowhere" }), null);
  assert.equal(validateAnswer(block, undefined)?.code, "required");
  assert.equal(validateAnswer(block, null)?.code, "required");
  assert.equal(validateAnswer({ ...block, required: false }, undefined), null);
});

test("location_request: out-of-range, non-numeric and oversized answers are refused", () => {
  const block: LocationRequestBlock = { kind: "location_request", label: "Where are you?" };
  assert.equal(validateAnswer(block, { latitude: 91, longitude: 0 })?.code, "type");
  assert.equal(validateAnswer(block, { latitude: 0, longitude: -181 })?.code, "type");
  assert.equal(validateAnswer(block, { latitude: Number.NaN, longitude: 0 })?.code, "type");
  assert.equal(validateAnswer(block, { latitude: "12", longitude: "77" })?.code, "type");
  assert.equal(validateAnswer(block, "12.97,77.59")?.code, "type");
  assert.equal(validateAnswer(block, [1, 2])?.code, "type");
  assert.equal(validateAnswer(block, { latitude: 1, longitude: 1, name: "x".repeat(MAX_LOCATION_TEXT_LENGTH + 1) })?.code, "type");
  assert.equal(validateAnswer(block, { latitude: 1, longitude: 1, address: 5 })?.code, "type");
});

test("isLocationAnswer: only a well-formed place passes", () => {
  assert.equal(isLocationAnswer({ latitude: 0, longitude: 0 }), true);
  assert.equal(isLocationAnswer({ latitude: 0 }), false);
  assert.equal(isLocationAnswer(null), false);
  assert.equal(isLocationAnswer({ latitude: Infinity, longitude: 0 }), false);
});

const bookingForm: FormBlock = {
  kind: "form",
  label: "Book a visit",
  fields: [
    { key: "email", kind: "text_input", label: "Email", inputType: "email" },
    { key: "plan", kind: "options", label: "Plan", options: [{ label: "Basic", value: "basic" }, { label: "Pro", value: "pro" }] },
    { key: "days", kind: "options", label: "Days", multiple: true, required: false, options: [{ label: "Mon", value: "mon" }, { label: "Tue", value: "tue" }] },
  ],
};

test("form: every field is checked by its own rules, and the problem names the field", () => {
  assert.equal(validateAnswer(bookingForm, { email: "me@example.com", plan: "pro" }), null);
  assert.equal(validateAnswer(bookingForm, { email: "me@example.com", plan: "pro", days: ["mon", "tue"] }), null);

  const badEmail = validateAnswer(bookingForm, { email: "nope", plan: "pro" });
  assert.equal(badEmail?.code, "pattern");
  assert.match(badEmail?.message ?? "", /^Email: /);

  const noPlan = validateAnswer(bookingForm, { email: "me@example.com" });
  assert.equal(noPlan?.code, "required");
  assert.match(noPlan?.message ?? "", /^Plan: /);

  // A value the field did not offer is refused, whatever the client sent.
  assert.equal(validateAnswer(bookingForm, { email: "me@example.com", plan: "gold" })?.code, "option");
  // So is a key the form never asked.
  assert.equal(validateAnswer(bookingForm, { email: "me@example.com", plan: "pro", admin: "yes" })?.code, "type");
});

test("form: nothing, or a shape that is not an answer, follows `required`", () => {
  assert.equal(validateAnswer(bookingForm, undefined)?.code, "required");
  assert.equal(validateAnswer({ ...bookingForm, required: false }, undefined), null);
  assert.equal(validateAnswer(bookingForm, "text")?.code, "type");
  assert.equal(validateAnswer(bookingForm, ["a"])?.code, "type");
  assert.equal(validateAnswer(bookingForm, { email: 5 })?.code, "type");
  assert.equal(validateAnswer(bookingForm, { email: { nested: true } })?.code, "type");
});

test("form: an optional form handed back blank counts as skipped", () => {
  const optional: FormBlock = { ...bookingForm, required: false };
  assert.equal(validateAnswer(optional, { email: "", plan: "", days: [] }), null);
  // Part-filled is a real attempt and is held to every field's rules.
  assert.equal(validateAnswer(optional, { email: "me@example.com" })?.code, "required");
});

test("form: a flowId-only form has no fields to check, so only its shape is checked", () => {
  const external: FormBlock = { kind: "form", label: "Survey", flowId: "1234567890" };
  assert.equal(validateAnswer(external, { anything: "goes", list: ["a", "b"] }), null);
  assert.equal(validateAnswer(external, { anything: 5 })?.code, "type");
  assert.equal(validateAnswer(external, undefined)?.code, "required");
});

test("isFormAnswer: bounded plain objects of strings and string arrays only", () => {
  assert.equal(isFormAnswer({ a: "x", b: ["y"] }), true);
  assert.equal(isFormAnswer({}), true);
  assert.equal(isFormAnswer(null), false);
  assert.equal(isFormAnswer([]), false);
  assert.equal(isFormAnswer({ a: 1 }), false);
  assert.equal(isFormAnswer({ a: [1] }), false);
  assert.equal(isFormAnswer({ "": "x" }), false);
  assert.equal(isFormAnswer({ a: "x".repeat(MAX_ANSWER_LENGTH + 1) }), false);
  const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, "v"]));
  assert.equal(isFormAnswer(many), false);
});

test("a block that asks nothing is always valid", () => {
  assert.equal(validateAnswer({ kind: "link_button", label: "Go", url: "/x" }, undefined), null);
  assert.equal(validateAnswer({ kind: "carousel_v9" }, "anything"), null);
});

test("an issue carries the value of the rule that failed, so a caller can word it in another language", () => {
  const text = (validations: Record<string, unknown>, value: string) =>
    validateAnswer({ kind: "text_input", label: "x", validations } as never, value);
  assert.equal(text({ minLength: 20 }, "short")?.limit, 20);
  assert.equal(text({ maxLength: 3 }, "toolong")?.limit, 3);
  assert.equal(validateAnswer({ kind: "text_input", label: "x", inputType: "number", validations: { min: 5 } } as never, "2")?.limit, 5);
  assert.equal(validateAnswer({ kind: "text_input", label: "x", inputType: "number", validations: { max: 5 } } as never, "9")?.limit, 5);
  assert.equal(validateAnswer({ kind: "attachment_request", label: "x", accept: "image", multiple: true, validations: { max: 2 } } as never, [{ size: 1 }, { size: 1 }, { size: 1 }])?.limit, 2);
  assert.equal(validateAnswer({ kind: "attachment_request", label: "x", accept: "image", validations: { maxSizeMB: 1 } } as never, [{ size: 2 * 1024 * 1024 }])?.limit, 1);
  // Rules with no value have no limit field at all.
  const required = validateAnswer({ kind: "text_input", label: "x" } as never, "");
  assert.equal(required?.code, "required");
  assert.ok(required && !("limit" in required));
});
