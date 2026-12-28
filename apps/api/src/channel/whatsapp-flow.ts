import crypto from "node:crypto";
import {
  isFormAnswer,
  type FormAnswer,
  type FormBlock,
  type OptionsBlock,
  type TextInputBlock,
} from "@sentix-ai/protocol";
import { toolError } from "../errors/chat-error.js";
import type { WhatsAppWords } from "@sentix-ai/types";
import { GRAPH_API_VERSION, WHATSAPP_WORDS, exitHint } from "./whatsapp-reply.js";

/**
 * WhatsApp Flows: Meta's native in-app forms. This module turns a `form` block into a Flow, puts
 * that Flow in the customer's Meta account, and reads the answers a visitor submits.
 *
 * Only the simplest kind of Flow is used: ONE screen, no data endpoint, so no encryption keys and
 * no public route are needed. The screen shows every field and a Submit button; submitting ends the
 * Flow and Meta delivers the answers as an `nfm_reply` message, which `parseFlowResponse` reads.
 *
 * Everything here is pure except `publishFlow`, which makes the Graph API calls.
 */

/** The Flow JSON version written into every Flow. Meta marks 7.3 as the recommended version; the
 *  components used here (inputs, dropdown, radio, checkbox, date picker, footer) are unchanged
 *  since 5.0, where the date picker started to answer in `YYYY-MM-DD`. */
export const FLOW_JSON_VERSION = "7.3";

/** Id of the one screen of a generated Flow. A message that opens the Flow names it as the entry. */
export const FLOW_SCREEN_ID = "FORM";

/** Meta allows 50 components on a screen. Each field takes one (two when its label is too long for
 *  the component and is shown as text above it), and the Submit button takes one. */
const MAX_COMPONENTS = 50;

/** Longest label each Flow component shows; a longer field label is cut and the full text is shown
 *  as a line of text above the component. Numbers are Meta's documented limits. */
const LABEL_MAX = { input: 20, choice: 30, date: 40 } as const;
/** Most characters of a choice title, of an option description, and of a helper text. */
const TITLE_MAX = 30;
const DESCRIPTION_MAX = 300;
const HELPER_MAX = 80;
/** Most options a radio group or a checkbox group shows, and a dropdown. */
const GROUP_OPTIONS_MAX = 20;
const DROPDOWN_OPTIONS_MAX = 200;
/** A single choice with more options than this is a dropdown instead of a radio group. */
const RADIO_OPTIONS_MAX_SHOWN = 6;
/** Longest title of the screen, and of the Submit button. */
const SCREEN_TITLE_MAX = 30;

/** One Flow JSON component. Kept loose on purpose: Meta owns this schema and it grows by version. */
type FlowComponent = Record<string, unknown>;

/** The result of `buildFlowJson`: the Flow as text and the id of its entry screen, or the reason
 *  the form cannot be shown as a Flow. */
export type FlowBuild = { ok: true; json: string; screen: string } | { ok: false; reason: string };

/** Cuts `text` to `max` characters, ending with an ellipsis when it was cut. */
function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** `value` as a whole number, or `undefined` when it is not one (a bound may be a string). */
function wholeNumber(value: number | string | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isInteger(n) ? n : undefined;
}

/**
 * Builds the Flow JSON for a form's `fields`.
 *
 * Mapping: `text_input` becomes a text box (`input-type` text, number, email or phone; a long text
 * box for `multiline`; the date picker for `date`), and `options` a radio group, a dropdown (when
 * `display` is `"select"` or there are many options) or, with `multiple`, a checkbox group. Rules
 * Meta can show (`required`, lengths, a pattern, how many choices) are passed on; the rest are
 * checked by the server when the answers come back, with the same function the web uses.
 *
 * A form is refused (`ok: false`) when some part cannot be a Flow: no fields, too many components
 * for one screen, or more options than the component allows.
 *
 * @param block - The form.
 * @returns The Flow JSON text and its entry screen, or why it cannot be built.
 */
export function buildFlowJson(block: FormBlock, words: WhatsAppWords = WHATSAPP_WORDS): FlowBuild {
  const fields = block.fields ?? [];
  if (fields.length === 0) return { ok: false, reason: "the form has no fields" };

  const children: FlowComponent[] = [];
  for (const field of fields) {
    const built = field.kind === "options" ? optionsComponents(field as OptionsBlock & { key: string }) : textComponents(field as TextInputBlock & { key: string });
    if ("reason" in built) return { ok: false, reason: `field "${field.key}": ${built.reason}` };
    children.push(...built.components);
  }

  // Submit ends the Flow and hands every answer to the webhook, keyed by the field's key. `${form.x}`
  // is Meta's own syntax for "what the user entered in the input named x".
  const payload: Record<string, string> = {};
  for (const field of fields) payload[field.key] = "${form." + field.key + "}";
  children.push({ type: "Footer", label: clip(words.flowSubmit, SCREEN_TITLE_MAX), "on-click-action": { name: "complete", payload } });

  if (children.length > MAX_COMPONENTS) return { ok: false, reason: `${children.length} components do not fit one screen (the limit is ${MAX_COMPONENTS})` };

  const flow = {
    version: FLOW_JSON_VERSION,
    screens: [
      {
        id: FLOW_SCREEN_ID,
        title: clip(block.label, SCREEN_TITLE_MAX),
        terminal: true,
        success: true,
        layout: { type: "SingleColumnLayout", children },
      },
    ],
  };
  return { ok: true, json: JSON.stringify(flow), screen: FLOW_SCREEN_ID };
}

/**
 * The components for one label: when it fits the component the label is used as is; when it is too
 * long the component gets the cut label and the whole text is shown above it, so no question is
 * ever shown half-asked.
 */
function withLabel(fullLabel: string, max: number, make: (label: string) => FlowComponent): FlowComponent[] {
  if (fullLabel.length <= max) return [make(fullLabel)];
  return [{ type: "TextBody", text: fullLabel }, make(clip(fullLabel, max))];
}

/** Flow components for a `text_input` field. */
function textComponents(field: TextInputBlock & { key: string }): { components: FlowComponent[] } | { reason: string } {
  const required = field.required !== false;
  const rules = field.validations ?? {};

  if (field.inputType === "date") {
    const isDay = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x);
    return {
      components: withLabel(field.label, LABEL_MAX.date, (label) => ({
        type: "DatePicker",
        name: field.key,
        label,
        ...(isDay(rules.min) ? { "min-date": rules.min } : {}),
        ...(isDay(rules.max) ? { "max-date": rules.max } : {}),
      })),
    };
  }

  if (field.inputType === "multiline") {
    return {
      components: withLabel(field.label, LABEL_MAX.input, (label) => ({
        type: "TextArea",
        name: field.key,
        label,
        required,
        ...(rules.maxLength !== undefined ? { "max-length": String(rules.maxLength) } : {}),
        ...(typeof field.defaultValue === "string" ? { "init-value": field.defaultValue } : {}),
      })),
    };
  }

  // Every other type is a text box; the input type only changes the keyboard and Meta's own check.
  const inputType =
    field.inputType === "number" ? "number" : field.inputType === "email" ? "email" : field.inputType === "tel" || field.inputType === "mobile" ? "phone" : "text";
  // Meta accepts a pattern only for plain text and number boxes, and then insists on a helper text.
  const pattern = (inputType === "text" || inputType === "number") && rules.pattern !== undefined ? rules.pattern : undefined;
  return {
    components: withLabel(field.label, LABEL_MAX.input, (label) => ({
      type: "TextInput",
      name: field.key,
      label,
      "input-type": inputType,
      required,
      ...(inputType !== "number" && rules.minLength !== undefined ? { "min-chars": String(rules.minLength) } : {}),
      ...(inputType !== "number" && rules.maxLength !== undefined ? { "max-chars": String(rules.maxLength) } : {}),
      ...(pattern !== undefined ? { pattern, "helper-text": clip(field.label, HELPER_MAX) } : {}),
      ...(field.defaultValue !== undefined ? { "init-value": String(field.defaultValue) } : {}),
    })),
  };
}

/** The option ids a choice field starts with: its `defaultValue`, limited to values it offers. */
function initialChoices(field: OptionsBlock): string[] {
  const wanted = field.defaultValue === undefined ? [] : [field.defaultValue].flat();
  return wanted.filter((value) => field.options.some((o) => o.value === value));
}

/** `init-value` for a single-choice component (a dropdown or radio buttons), or nothing. */
function initialChoice(field: OptionsBlock): { "init-value"?: string } {
  const [first] = initialChoices(field);
  return first === undefined ? {} : { "init-value": first };
}

/** Flow components for an `options` field. */
function optionsComponents(field: OptionsBlock & { key: string }): { components: FlowComponent[] } | { reason: string } {
  const required = field.required !== false;
  const count = field.options.length;
  const dataSource = field.options.map((o) => ({
    id: o.value,
    title: clip(o.label, TITLE_MAX),
    ...(o.description ? { description: clip(o.description, DESCRIPTION_MAX) } : {}),
  }));

  if (field.multiple) {
    if (count > GROUP_OPTIONS_MAX) return { reason: `a multiple choice shows at most ${GROUP_OPTIONS_MAX} options (this one has ${count})` };
    const min = wholeNumber(field.validations?.min);
    const max = wholeNumber(field.validations?.max);
    return {
      components: withLabel(field.label, LABEL_MAX.choice, (label) => ({
        type: "CheckboxGroup",
        name: field.key,
        label,
        required,
        "data-source": dataSource,
        ...(initialChoices(field).length > 0 ? { "init-value": initialChoices(field) } : {}),
        ...(min !== undefined ? { "min-selected-items": min } : {}),
        ...(max !== undefined ? { "max-selected-items": max } : {}),
      })),
    };
  }

  // A short single choice reads best as radio buttons; a long one, or one the author asked to be a
  // dropdown (`display: "select"`), is a dropdown.
  if (field.display === "select" || count > RADIO_OPTIONS_MAX_SHOWN) {
    if (count > DROPDOWN_OPTIONS_MAX) return { reason: `a dropdown shows at most ${DROPDOWN_OPTIONS_MAX} options (this one has ${count})` };
    return {
      components: withLabel(field.label, LABEL_MAX.input, (label) => ({ type: "Dropdown", name: field.key, label, required, "data-source": dataSource, ...initialChoice(field) })),
    };
  }
  return {
    components: withLabel(field.label, LABEL_MAX.choice, (label) => ({ type: "RadioButtonsGroup", name: field.key, label, required, "data-source": dataSource, ...initialChoice(field) })),
  };
}

/**
 * The message used when a form cannot be shown as a Flow (no `businessAccountId`, a form Flows
 * cannot express, or Meta refusing the Flow): the label and each field's question, and a request
 * to answer in the next message. The reply is then an ordinary message, which an LLM server reads
 * as words.
 *
 * @param block - The form.
 * @returns The message body.
 */
export function formFallbackText(block: FormBlock, words: WhatsAppWords = WHATSAPP_WORDS): string {
  const questions = (block.fields ?? []).map((f) => `- ${f.label}`);
  const exit = exitHint(block.required !== false, words);
  return [block.label, ...(block.hint ? [block.hint] : []), ...questions, words.answerInOneMessage, exit].join("\n");
}

/** A short stable key for a Flow JSON text: the same form always maps to the same Flow, so the
 *  Flow is published once and reused. */
export function flowHash(json: string): string {
  return crypto.createHash("sha256").update(json).digest("hex");
}

/**
 * Creates a Flow in the customer's WhatsApp Business Account and publishes it, in one call (Meta
 * accepts the Flow JSON and `publish: true` together). A published Flow can never be edited, so a
 * changed form is simply a new Flow.
 *
 * Meta checks the JSON on upload and answers with `validation_errors`; a Flow with errors is left
 * as a draft, so it is deleted again and the first error is reported, which is where a mistake in
 * a form shows up first.
 *
 * @param args.accessToken - The same bearer token the messages use.
 * @param args.businessAccountId - The WhatsApp Business Account the Flow belongs to.
 * @param args.name - A name for the Flow, shown in Meta's Flow list.
 * @param args.json - The Flow JSON text from `buildFlowJson`.
 * @param args.fetchImpl - The `fetch` to call the Graph API with.
 * @returns The id of the published Flow.
 * @throws A tool error `whatsapp_flow_failed` when Meta refuses the call, or `whatsapp_flow_invalid`
 *   when it reports problems with the Flow JSON.
 */
export async function publishFlow(args: {
  accessToken: string;
  businessAccountId: string;
  name: string;
  json: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  const headers = { Authorization: `Bearer ${args.accessToken}`, "Content-Type": "application/json" };
  const base = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
  const response = await args.fetchImpl(`${base}/${args.businessAccountId}/flows`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: args.name, categories: ["OTHER"], flow_json: args.json, publish: true }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw toolError("whatsapp_flow_failed", `WhatsApp Flows API returned ${response.status}: ${detail}`);
  }
  const body = (await response.json().catch(() => ({}))) as { id?: unknown; validation_errors?: unknown };
  const errors = Array.isArray(body.validation_errors) ? (body.validation_errors as Array<Record<string, unknown>>) : [];

  if (typeof body.id === "string" && errors.length === 0) return body.id;

  // A draft with errors cannot be published and would sit in the customer's account for ever.
  if (typeof body.id === "string") {
    await args.fetchImpl(`${base}/${body.id}`, { method: "DELETE", headers }).catch(() => undefined);
  }
  const first = errors[0];
  const where = Array.isArray(first?.pointers) ? (first.pointers as Array<Record<string, unknown>>)[0]?.path : undefined;
  const why = typeof first?.message === "string" ? first.message : "no Flow id was returned";
  throw toolError("whatsapp_flow_invalid", `Meta rejected the Flow: ${why}${typeof where === "string" ? ` (at ${where})` : ""}`, false);
}

/**
 * Reads the answers out of the `response_json` of an `nfm_reply` (what Meta sends when a visitor
 * submits a Flow). Meta sends it as a JSON string; an already parsed object is accepted too.
 *
 * Kept: text answers, and lists of text (a checkbox group). Meta's own `flow_token` is dropped,
 * numbers are turned into text, and anything else (a photo or document picker's file references,
 * nested objects) is left out, because files are not supported in a form.
 *
 * @param responseJson - `nfm_reply.response_json`, as received.
 * @returns The answers by field name, or `undefined` when it is not readable as a form answer.
 */
export function parseFlowResponse(responseJson: unknown): FormAnswer | undefined {
  let value: unknown = responseJson;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;

  const answers: FormAnswer = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (key === "flow_token") continue;
    if (typeof raw === "string") answers[key] = raw;
    else if (typeof raw === "number" && Number.isFinite(raw)) answers[key] = String(raw);
    else if (Array.isArray(raw) && raw.every((item) => typeof item === "string")) answers[key] = raw as string[];
  }
  return isFormAnswer(answers) ? answers : undefined;
}
