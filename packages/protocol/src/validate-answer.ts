import {
  MAX_FORM_FIELDS,
  MAX_LOCATION_TEXT_LENGTH,
  type AttachmentRequestBlock,
  type FormAnswer,
  type FormBlock,
  type LocationAnswer,
  type LocationRequestBlock,
  type OptionsBlock,
  type TextInputBlock,
  type UiBlock,
  type Validations,
} from "./ui-schema.js";

/**
 * One shared answer check for every input block (`text_input`, `options`, `attachment_request`,
 * `location_request`).
 *
 * Why it lives in the protocol package: the same rules must run in three places and give the same
 * verdict in each. The widget uses it to keep Submit disabled until the answer is valid, a guided
 * server uses it before it routes on an answer, and an LLM server uses it against the block it
 * sent before the model is ever called. One function, zero dependencies, so the three cannot
 * drift apart.
 */

/** Loose but real email shape check: local-part "@" domain-with-at-least-one-dot. Native
 *  `type="email"` constraint validation alone accepts things like "ss@ss" — it only requires an
 *  "@", not an actual domain — which is why an explicit default pattern is worth having here
 *  even though `validations.pattern` is already an author-overridable field. */
export const DEFAULT_EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";

/** 10 digits, first digit 6–9 — the standard shape for an Indian mobile number. */
export const DEFAULT_MOBILE_PATTERN = "^[6-9][0-9]{9}$";

/** No strict shape requirement (country/STD codes vary in length worldwide) — just digits,
 *  spaces and dashes, 6–15 characters' worth. Only used when the block doesn't supply its own
 *  `validations.pattern` for a `"tel"` field's number half. */
export const DEFAULT_TEL_NUMBER_PATTERN = "^[0-9 -]{6,15}$";

/** The country/STD code half of a `"tel"` answer (`"+91 9876543210"`): an optional "+" and 1–4
 *  digits. */
export const TEL_CODE_PATTERN = "^\\+?[0-9]{1,4}$";

/** Longest text answer the shared check will run a pattern against. A pattern comes from a flow or
 *  tool author, but it is matched against what a visitor typed, so the input is capped first: a
 *  badly written pattern can then only be slow on a bounded string. */
export const MAX_ANSWER_LENGTH = 10_000;

/** What went wrong with an answer. A stable code a caller can map to its own wording, plus an
 *  English `message` that is good enough to show as is. */
export interface AnswerIssue {
  /** Which rule failed. `"type"` means the answer was not the shape the block asks for at all. */
  code: "required" | "type" | "pattern" | "min" | "max" | "step" | "minLength" | "maxLength" | "maxSizeMB" | "option";
  /** Plain English explanation, safe to show to the visitor. */
  message: string;
  /**
   * The value of the rule that failed, when it has one: the bound of `min`, `max`, `minLength` or
   * `maxLength`, the `step`, or the `maxSizeMB`. Lets a caller word the message itself in another
   * language ("at least {limit} characters") without parsing the English text. Absent for rules
   * with no value (`required`, `type`, `option`, `pattern`).
   */
  limit?: number | string;
}

/** Anything with a byte size: a browser `File`, or the `{ size }` a server learned from an upload. */
export interface SizedFile {
  size: number;
}

/**
 * The rules a text input actually applies: the author's `validations` with the built-in defaults
 * of the `inputType` filled in (an email pattern, a 10-digit mobile number). The widget uses it
 * for the native `<input>` attributes too, so what the browser enforces and what the server
 * re-checks are the same.
 *
 * @param inputType - The block's `inputType`, if any.
 * @param validations - The block's own rules, if any. Never mutated.
 * @returns A new `Validations` with the defaults merged in; the author's keys always win.
 */
export function effectiveTextValidations(inputType: TextInputBlock["inputType"], validations?: Validations): Validations {
  const merged: Validations = { ...validations };
  if (merged.pattern === undefined) {
    if (inputType === "email") merged.pattern = DEFAULT_EMAIL_PATTERN;
    else if (inputType === "mobile") merged.pattern = DEFAULT_MOBILE_PATTERN;
    else if (inputType === "tel") merged.pattern = DEFAULT_TEL_NUMBER_PATTERN;
  }
  // A mobile number is exactly 10 digits unless the author says otherwise.
  if (inputType === "mobile") {
    if (merged.minLength === undefined) merged.minLength = 10;
    if (merged.maxLength === undefined) merged.maxLength = 10;
  }
  return merged;
}

/**
 * Checks one answer against the block that asked for it.
 *
 * @param block - The block exactly as it was sent to the user. A server must pass the block it
 *   sent, never rules a client reports, or the check proves nothing.
 * @param value - The answer. A string or number for `text_input`; a string, or an array of
 *   strings when the block is `multiple`, for `options`; an array of `{ size }` files for
 *   `attachment_request`; a `LocationAnswer` for `location_request`. `undefined`/`null` mean
 *   "nothing was answered".
 * @returns `null` when the answer passes (or the block is not an input, so there is nothing to
 *   check), otherwise the first rule it breaks.
 */
export function validateAnswer(block: UiBlock, value: unknown): AnswerIssue | null {
  switch (block.kind) {
    case "text_input":
      return validateText(block as TextInputBlock, value);
    case "options":
      return validateOptions(block as OptionsBlock, value);
    case "attachment_request":
      return validateFiles(block as AttachmentRequestBlock, value);
    case "location_request":
      return validateLocation(block as LocationRequestBlock, value);
    case "form":
      return validateForm(block as FormBlock, value);
    default:
      // Links, downloads and unknown kinds ask nothing of the user.
      return null;
  }
}

/** True for `undefined`, `null` and the empty string: "the user gave no answer". */
function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/** Builds an `AnswerIssue`. */
function issue(code: AnswerIssue["code"], message: string, limit?: number | string): AnswerIssue {
  return limit === undefined ? { code, message } : { code, message, limit };
}

/** ISO shape each date/time `inputType` submits. A value that does not fit can never be compared
 *  with `min`/`max`, so it is refused as the wrong type. */
const TEMPORAL_SHAPES: Partial<Record<NonNullable<TextInputBlock["inputType"]>, RegExp>> = {
  date: /^\d{4}-\d{2}-\d{2}$/,
  month: /^\d{4}-\d{2}$/,
  week: /^\d{4}-W\d{2}$/,
  time: /^\d{2}:\d{2}(:\d{2})?$/,
};

/** The scheme a `"url"` answer must state ("https://", ...). The widget adds "https://" for a
 *  visitor who typed a bare "abc.com", so by the time it reaches a server it is always present. */
const URL_WITH_SCHEME = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\/\S+$/;

/**
 * Compiles an author's pattern so it must match the WHOLE answer, like the native `pattern`
 * attribute does. An uncompilable pattern is skipped (`undefined`): that is the author's bug, not
 * something the visitor can fix, and `isUiBlock` already refuses such a block when it is produced.
 */
function compileFullMatch(pattern: string): RegExp | undefined {
  try {
    return new RegExp(`^(?:${pattern})$`);
  } catch {
    return undefined;
  }
}

/** Reads a `min`/`max` bound as a finite number, or `undefined` when it is not one. */
function asNumber(bound: number | string | undefined): number | undefined {
  if (bound === undefined || bound === "") return undefined;
  const n = Number(bound);
  return Number.isFinite(n) ? n : undefined;
}

/** Checks a `text_input` answer. */
function validateText(block: TextInputBlock, value: unknown): AnswerIssue | null {
  const required = block.required !== false;

  if (isBlank(value)) {
    return required ? issue("required", "This answer is required.") : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return issue("type", "Enter a valid number.");
  } else if (typeof value !== "string") {
    return issue("type", "That answer is not valid.");
  }

  const text = typeof value === "number" ? String(value) : value.trim();
  // Whitespace only counts as no answer, the same way the widget's own check reads it.
  if (text === "") return required ? issue("required", "This answer is required.") : null;
  if (text.length > MAX_ANSWER_LENGTH) return issue("maxLength", `Use at most ${MAX_ANSWER_LENGTH} characters.`, MAX_ANSWER_LENGTH);

  const inputType = block.inputType;
  const rules = effectiveTextValidations(inputType, block.validations);
  const isNumeric = inputType === "number" || inputType === "range";
  const temporalShape = inputType ? TEMPORAL_SHAPES[inputType] : undefined;

  // 1. The answer has the shape its input type implies.
  if (isNumeric && !Number.isFinite(Number(text))) return issue("type", "Enter a valid number.");
  if (temporalShape && !temporalShape.test(text)) return issue("type", "Enter a valid date or time.");
  if (inputType === "url" && !URL_WITH_SCHEME.test(text)) return issue("type", "Enter a valid web address.");

  // 2. Range: numbers compare as numbers, ISO dates/times compare as text (their fixed-width
  //    format sorts the same way as the moments they name).
  if (isNumeric) {
    const n = Number(text);
    const min = asNumber(rules.min);
    const max = asNumber(rules.max);
    if (min !== undefined && n < min) return issue("min", `Enter ${min} or more.`, min);
    if (max !== undefined && n > max) return issue("max", `Enter ${max} or less.`, max);
    if (rules.step !== undefined && rules.step > 0) {
      // Steps count from `min` (or 0). Compare with a small tolerance, because 0.1 + 0.2 style
      // floating point error would otherwise reject a perfectly good decimal step.
      const steps = (n - (min ?? 0)) / rules.step;
      if (Math.abs(steps - Math.round(steps)) > 1e-9) return issue("step", `Enter a multiple of ${rules.step}.`, rules.step);
    }
  } else if (temporalShape) {
    if (rules.min !== undefined && rules.min !== "" && text < String(rules.min)) return issue("min", `Enter ${rules.min} or later.`, String(rules.min));
    if (rules.max !== undefined && rules.max !== "" && text > String(rules.max)) return issue("max", `Enter ${rules.max} or earlier.`, String(rules.max));
  }

  // 3. Length and pattern apply to text-like input only. A split "tel" answer is "<code> <number>":
  //    the code has its own fixed shape, and the length and pattern rules are about the number.
  if (!isNumeric && !temporalShape) {
    let subject = text;
    if (inputType === "tel") {
      const space = text.indexOf(" ");
      const code = space === -1 ? "" : text.slice(0, space);
      subject = space === -1 ? text : text.slice(space + 1).trim();
      if (code !== "" && !new RegExp(TEL_CODE_PATTERN).test(code)) return issue("pattern", "Enter a valid country code.");
    }
    if (rules.minLength !== undefined && subject.length < rules.minLength) {
      return issue("minLength", `Use at least ${rules.minLength} characters.`, rules.minLength);
    }
    if (rules.maxLength !== undefined && subject.length > rules.maxLength) {
      return issue("maxLength", `Use at most ${rules.maxLength} characters.`, rules.maxLength);
    }
    if (rules.pattern !== undefined) {
      const re = compileFullMatch(rules.pattern);
      if (re && !re.test(subject)) return issue("pattern", "That answer is not in the expected format.");
    }
  }
  return null;
}

/** Checks an `options` answer: only values the block offered, in the number the block allows. */
function validateOptions(block: OptionsBlock, value: unknown): AnswerIssue | null {
  const required = block.required !== false;

  let picked: string[];
  if (isBlank(value)) {
    picked = [];
  } else if (typeof value === "string") {
    picked = [value];
  } else if (Array.isArray(value) && value.every((v) => typeof v === "string")) {
    // An array is only a legal answer to a `multiple` block: it is how the two are told apart.
    if (!block.multiple) return issue("type", "Pick one option.");
    picked = value as string[];
  } else {
    return issue("type", "That answer is not valid.");
  }

  if (picked.length === 0) return required ? issue("required", "Choose an option.") : null;

  // Every pick must be one of the options this block offered, and none twice. Checking the
  // block's own list (not anything the client sent) is what stops a forged value.
  const offered = new Set(block.options.map((o) => o.value));
  if (new Set(picked).size !== picked.length) return issue("option", "Each option can only be chosen once.");
  if (!picked.every((p) => offered.has(p))) return issue("option", "Choose one of the listed options.");

  if (block.multiple) {
    const min = asNumber(block.validations?.min);
    const max = asNumber(block.validations?.max);
    if (min !== undefined && picked.length < min) return issue("min", `Choose at least ${min}.`, min);
    if (max !== undefined && picked.length > max) return issue("max", `Choose at most ${max}.`, max);
  }
  return null;
}

/**
 * True when `value` is a well-formed `LocationAnswer`: finite coordinates inside the valid ranges,
 * and `name`/`address`, when present, strings no longer than `MAX_LOCATION_TEXT_LENGTH`. Shared by
 * the answer check below, the web channel's request check and the engine, so every entry point
 * reads a location the same way.
 *
 * @param value - Anything.
 * @returns True when it can safely be used as a `LocationAnswer`.
 */
export function isLocationAnswer(value: unknown): value is LocationAnswer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const text = (x: unknown): boolean => x === undefined || (typeof x === "string" && x.length <= MAX_LOCATION_TEXT_LENGTH);
  return (
    typeof v.latitude === "number" &&
    Number.isFinite(v.latitude) &&
    v.latitude >= -90 &&
    v.latitude <= 90 &&
    typeof v.longitude === "number" &&
    Number.isFinite(v.longitude) &&
    v.longitude >= -180 &&
    v.longitude <= 180 &&
    text(v.name) &&
    text(v.address)
  );
}

/** Checks a `location_request` answer: present (unless optional) and a well-formed place. */
function validateLocation(block: LocationRequestBlock, value: unknown): AnswerIssue | null {
  if (value === undefined || value === null) return block.required !== false ? issue("required", "Share a location.") : null;
  if (!isLocationAnswer(value)) return issue("type", "That location is not valid.");
  return null;
}

/** Most keys a `FormAnswer` may carry when the form's fields are not known (a form built in
 *  Meta's own builder): generous for any real form, small enough to bound what is stored. */
const MAX_FORM_ANSWER_KEYS = 100;
/** Longest key of a `FormAnswer`, and most items of one array answer. */
const MAX_FORM_KEY_LENGTH = 100;
const MAX_FORM_ARRAY_ITEMS = 100;

/**
 * True when `value` has the shape of a `FormAnswer`: a plain object with a bounded number of
 * short keys, each holding a string (at most `MAX_ANSWER_LENGTH` characters) or an array of such
 * strings. It checks shape only; whether the answers pass the form's rules is `validateAnswer`.
 *
 * @param value - Anything.
 * @returns True when it can safely be used as a `FormAnswer`.
 */
export function isFormAnswer(value: unknown): value is FormAnswer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_FORM_ANSWER_KEYS) return false;
  const isText = (x: unknown): boolean => typeof x === "string" && x.length <= MAX_ANSWER_LENGTH;
  return entries.every(
    ([key, v]) =>
      key.length > 0 &&
      key.length <= MAX_FORM_KEY_LENGTH &&
      (isText(v) || (Array.isArray(v) && v.length <= MAX_FORM_ARRAY_ITEMS && v.every(isText))),
  );
}

/**
 * Checks a `form` answer. With `fields`, every field is checked against its own rules by the same
 * function that checks a single question, so a field behaves exactly as it would on its own; the
 * first problem is reported with the field's label in front, and a key that is not one of the
 * fields is refused. A form with only a `flowId` has no fields to check against, so only the shape
 * is checked.
 */
function validateForm(block: FormBlock, value: unknown): AnswerIssue | null {
  const required = block.required !== false;
  if (value === undefined || value === null) return required ? issue("required", "Fill in the form.") : null;
  if (!isFormAnswer(value)) return issue("type", "That answer is not valid.");
  const answers = value;
  const fields = block.fields;
  if (!fields || fields.length === 0) return null;
  if (fields.length > MAX_FORM_FIELDS) return issue("type", "That form is not valid.");

  // Only the form's own fields may be answered. An extra key is not something this form asked, and
  // refusing it is what lets a server pass on exactly the checked answers and nothing else.
  const known = new Set(fields.map((f) => f.key));
  if (Object.keys(answers).some((key) => !known.has(key))) return issue("type", "That answer is not valid.");

  // An optional form handed back completely blank counts as skipped, not as a pile of
  // "required" complaints for fields the visitor never meant to fill.
  const isBlankAnswer = (v: string | string[] | undefined): boolean => v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
  if (!required && fields.every((f) => isBlankAnswer(answers[f.key]))) return null;

  for (const field of fields) {
    const problem = validateAnswer(field, answers[field.key]);
    if (problem) return issue(problem.code, `${field.label}: ${problem.message}`);
  }
  return null;
}

/** Checks an `attachment_request` answer: how many files, and how big each is. */
function validateFiles(block: AttachmentRequestBlock, value: unknown): AnswerIssue | null {
  const required = block.required !== false;

  if (isBlank(value)) return required ? issue("required", "Attach a file.") : null;
  if (!Array.isArray(value) || !value.every((f) => typeof f === "object" && f !== null && typeof (f as SizedFile).size === "number")) {
    return issue("type", "That answer is not valid.");
  }
  const files = value as SizedFile[];
  if (files.length === 0) return required ? issue("required", "Attach a file.") : null;

  const rules = block.validations;
  const min = asNumber(rules?.min);
  // Without `multiple` exactly one file is accepted, whatever `max` says. A `combine` request is
  // always several pictures (merged into one), capped by `validations.max` or, failing that, by
  // the number it merges.
  const several = block.multiple === true || block.combine !== undefined;
  const max = several ? (asNumber(rules?.max) ?? block.combine?.maxFiles) : 1;
  if (min !== undefined && files.length < min) return issue("min", `Attach at least ${min} files.`, min);
  if (max !== undefined && files.length > max) return issue("max", `Attach at most ${max} ${max === 1 ? "file" : "files"}.`, max);

  if (rules?.maxSizeMB !== undefined) {
    const limit = rules.maxSizeMB * 1024 * 1024;
    if (files.some((f) => f.size > limit)) return issue("maxSizeMB", `Each file must be ${rules.maxSizeMB} MB or smaller.`, rules.maxSizeMB);
  }
  return null;
}
