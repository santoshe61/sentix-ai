import { h } from "preact";
import { useState } from "preact/hooks";
import {
  effectiveTextValidations,
  validateAnswer,
  type FormAnswer,
  type FormBlock,
  type FormField,
  type OptionsBlock,
  type TextInputBlock,
} from "@sentix-ai/protocol";
import { CheckIcon } from "./icons.js";
import { InlineText } from "./FormattedText.js";
import { CardHint } from "./CardHint.js";

/**
 * The `form` block: several questions in one card with a single Submit.
 *
 * Each field is an ordinary `text_input` or `options` block with a `key`, and is checked by the
 * very same `validateAnswer` the single-question cards and the server use, so a field behaves here
 * exactly as it would asked on its own. Submit stays disabled until every field passes; a field
 * shows its problem once the user has touched it, never before.
 *
 * A form that only has a WhatsApp `flowId` (no `fields`) has nothing to draw on the web: the card
 * says so and the composer is not locked behind it (see `hasPendingForm` in `state.ts`).
 *
 * The answers are all text: a number field answers as the text typed, the same as on WhatsApp, so
 * one form means the same thing on both channels.
 */
export interface FormCardProps {
  /** The block exactly as sent. */
  block: FormBlock;
  /** What was submitted, once the card is locked: every field's answer by key, or `undefined` when
   *  the form was skipped. */
  answer?: FormAnswer;
  locked: boolean;
  /** Colour of the Submit button. */
  primaryColor: string;
  /** `i18n.strings` overrides; every key has a built-in English default (see `TEXT` below). */
  strings?: Record<string, string>;
  /**
   * @param value - Every answered field by key, or `undefined` for a skip of an optional form.
   * @param displayText - What becomes the turn's message text: a short note, empty for a skip.
   *   Never the answers themselves (they travel as `message.form`).
   */
  onSubmit: (value: FormAnswer | undefined, displayText: string) => void;
}

/** Built-in English copy, overridable one key at a time through `i18n.strings`. */
const TEXT = {
  formSubmit: "Submit",
  formSkip: "Skip",
  formSubmittedText: "Submitted the form",
  formWhatsAppOnly: "This form can only be filled in on WhatsApp.",
} as const;

/** `inputType` values that are the same-named native `<input type>`; the rest use a text box
 *  (`"tel"` and `"mobile"` use a phone box, `"multiline"` a text area). */
const NATIVE_INPUT_TYPES = new Set(["number", "date", "month", "week", "time", "email", "url"]);

/** A URL that already states its scheme; anything else gets "https://" in front, like the
 *  single-question card does, because that is what a visitor who typed "abc.com" means. */
const HAS_URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//;

/** The start value of one field: its default, or empty (an empty list for a multiple choice). */
function initialValue(field: FormField): string | string[] {
  if (field.kind === "options") {
    const options = field as OptionsBlock;
    if (options.multiple) return Array.isArray(options.defaultValue) ? options.defaultValue : typeof options.defaultValue === "string" ? [options.defaultValue] : [];
    return typeof options.defaultValue === "string" ? options.defaultValue : "";
  }
  const defaultValue = (field as TextInputBlock).defaultValue;
  return defaultValue === undefined ? "" : String(defaultValue);
}

/** What one field would answer right now, or `undefined` when it is blank (blank fields are left
 *  out of the answers; the field's own `required` decides whether that is allowed). */
function answerOf(field: FormField, raw: string | string[] | undefined): string | string[] | undefined {
  if (Array.isArray(raw)) return raw.length > 0 ? raw : undefined;
  let text = (raw ?? "").trim();
  if (text === "") return undefined;
  if (field.kind === "text_input" && (field as TextInputBlock).inputType === "url" && !HAS_URL_SCHEME.test(text)) text = `https://${text}`;
  return text;
}

/** One answer in words, for the locked card: an option's label rather than its machine value. */
function describeAnswer(field: FormField, value: string | string[] | undefined): string {
  if (value === undefined) return "—";
  if (field.kind === "options") {
    const options = (field as OptionsBlock).options;
    return (Array.isArray(value) ? value : [value]).map((v) => options.find((o) => o.value === v)?.label ?? v).join(", ");
  }
  return Array.isArray(value) ? value.join(", ") : value;
}

export function FormCard({ block, answer, locked, primaryColor, strings, onSubmit }: FormCardProps) {
  const text = (key: keyof typeof TEXT): string => strings?.[key] ?? TEXT[key];
  const fields = block.fields ?? [];

  const [values, setValues] = useState<Record<string, string | string[]>>(() => Object.fromEntries(fields.map((f) => [f.key, initialValue(f)])));
  /** Keys of the fields the user has changed or left, whose problems may now be shown. */
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  /** Makes the radio buttons of this card a group of their own, apart from other forms on the page. */
  const [groupId] = useState(() => `sentix-form-${Math.random().toString(36).slice(2)}`);

  if (fields.length === 0) {
    return (
      <div class="sentix-card">
        <div class="sentix-card-label"><InlineText text={block.label} /></div>
        <CardHint hint={block.hint} />
        <div class="sentix-form-note">{text("formWhatsAppOnly")}</div>
      </div>
    );
  }

  if (locked) {
    return (
      <div class="sentix-card">
        <div class="sentix-card-label"><InlineText text={block.label} /></div>
        {answer ? (
          <div class="sentix-form-answers">
            {fields.map((field) => (
              <div key={field.key}>
                <span class="sentix-form-answer-label">{field.label}: </span>
                {describeAnswer(field, answer[field.key])}
              </div>
            ))}
          </div>
        ) : (
          <div class="sentix-card-answer">
            <span>—</span>
            <CheckIcon color="oklch(65% 0.15 150)" />
          </div>
        )}
        <div class="sentix-card-footnote">{answer ? "Submitted · locked" : "Skipped · locked"}</div>
      </div>
    );
  }

  const touch = (key: string): void => setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  const setValue = (key: string, value: string | string[]): void => {
    setValues((prev) => ({ ...prev, [key]: value }));
    touch(key);
  };

  // What would be submitted right now, checked as a whole by the same function the server runs.
  const current: FormAnswer = {};
  for (const field of fields) {
    const value = answerOf(field, values[field.key]);
    if (value !== undefined) current[field.key] = value;
  }
  const issue = validateAnswer(block, current);
  /** An optional form with nothing filled in is valid (it counts as skipped), but sending it as
   *  an "answer" would only duplicate Skip, so Submit waits until something is entered. */
  const nothingEntered = block.required === false && Object.keys(current).length === 0;

  /** The problem to show under one field: only once touched, and only that field's own. */
  const problemOf = (field: FormField): string | undefined => {
    if (!touched.has(field.key)) return undefined;
    return validateAnswer(field, current[field.key])?.message;
  };

  const renderControl = (field: FormField) => {
    const value = values[field.key] ?? initialValue(field);
    if (field.kind === "options") {
      const options = field as OptionsBlock;
      if (options.multiple) {
        const picked = Array.isArray(value) ? value : [];
        return (
          <div class="sentix-form-choices">
            {options.options.map((option) => (
              <label key={option.value} class="sentix-form-choice">
                <input
                  type="checkbox"
                  checked={picked.includes(option.value)}
                  onChange={() => setValue(field.key, picked.includes(option.value) ? picked.filter((v) => v !== option.value) : [...picked, option.value])}
                />
                <span>
                  {option.label}
                  {option.description && <span class="sentix-option-description">{option.description}</span>}
                </span>
              </label>
            ))}
          </div>
        );
      }
      const chosen = typeof value === "string" ? value : "";
      // A long list, or one the author asked to be a dropdown, is a dropdown; a short one is radio buttons.
      if (options.display === "select" || options.options.length > 6) {
        return (
          <div class="sentix-form-control">
            <select class="sentix-card-select" value={chosen} onChange={(e) => setValue(field.key, (e.target as HTMLSelectElement).value)}>
              <option value="">—</option>
              {options.options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        );
      }
      return (
        <div class="sentix-form-choices">
          {options.options.map((option) => (
            <label key={option.value} class="sentix-form-choice">
              <input type="radio" name={`${groupId}-${field.key}`} checked={chosen === option.value} onChange={() => setValue(field.key, option.value)} />
              <span>
                {option.label}
                {option.description && <span class="sentix-option-description">{option.description}</span>}
              </span>
            </label>
          ))}
        </div>
      );
    }

    const input = field as TextInputBlock;
    const rules = effectiveTextValidations(input.inputType, input.validations);
    const stringValue = typeof value === "string" ? value : "";
    if (input.inputType === "multiline") {
      return (
        <div class="sentix-form-control">
          <textarea
            class="sentix-card-input sentix-card-textarea"
            value={stringValue}
            placeholder={input.placeholder}
            rows={3}
            maxLength={rules.maxLength}
            onInput={(e) => setValue(field.key, (e.target as HTMLTextAreaElement).value)}
            onBlur={() => touch(field.key)}
          />
        </div>
      );
    }
    const htmlType = input.inputType === "tel" || input.inputType === "mobile" ? "tel" : input.inputType && NATIVE_INPUT_TYPES.has(input.inputType) ? input.inputType : "text";
    return (
      <div class="sentix-form-control">
        <input
          class="sentix-card-input"
          // Same Preact 11 typing note as in MessageItem.tsx: the value is already a native input type.
          type={htmlType as "text"}
          value={stringValue}
          placeholder={input.placeholder}
          min={rules.min}
          max={rules.max}
          step={rules.step}
          maxLength={rules.maxLength}
          onInput={(e) => setValue(field.key, (e.target as HTMLInputElement).value)}
          onBlur={() => touch(field.key)}
        />
      </div>
    );
  };

  return (
    <div class="sentix-card">
      <div class="sentix-card-label"><InlineText text={block.label} /></div>
      <CardHint hint={block.hint} />
      <form
        class="sentix-form"
        // The fields are checked by `validateAnswer`, which is stricter than the browser's own bubbles.
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (issue === null && !nothingEntered) onSubmit(current, text("formSubmittedText"));
        }}
      >
        {fields.map((field) => {
          const problem = problemOf(field);
          return (
            <div key={field.key} class="sentix-form-field">
              <div class="sentix-form-field-label">
                <InlineText text={field.label} />
                {field.required === false ? " (optional)" : ""}
              </div>
              <CardHint hint={field.hint} />
              {renderControl(field)}
              {problem && (
                <div class="sentix-form-error" role="alert">
                  {problem}
                </div>
              )}
            </div>
          );
        })}
        <button type="submit" class="sentix-card-submit-wide" style={{ background: primaryColor }} title={issue ? issue.message : text("formSubmit")} disabled={issue !== null || nothingEntered}>
          {text("formSubmit")}
        </button>
        {block.required === false && (
          <button type="button" class="sentix-retry" style={{ color: primaryColor, borderColor: primaryColor }} onClick={() => onSubmit(undefined, "")}>
            {text("formSkip")}
          </button>
        )}
      </form>
    </div>
  );
}
