import {
  describeAccept,
  richTextToWhatsApp,
  mimeMatchesAccept,
  type AttachmentRequestBlock,
  type FormAnswer,
  type FormBlock,
  type LocationAnswer,
  type LocationRequestBlock,
  type OptionsBlock,
  type TextInputBlock,
  type UiBlock,
} from "@sentix-ai/protocol";

/**
 * Pure helpers that decide how a question is SHOWN on WhatsApp and how a reply to it is READ.
 *
 * WhatsApp has no form: a question is a chat bubble, buttons or a list, and the answer is whatever
 * the visitor types, taps or sends next. These functions bridge the two. They hold no state and do
 * no I/O (the handler remembers the last question per conversation), so every rule here is
 * testable on its own.
 *
 * The words below are fixed English. Guided-mode strings are translatable through
 * `GuidedServerConfig.strings`, but WhatsApp wording is deliberately not another config surface.
 */

/** The Graph API version every Meta call (messages, media, Flows) is made against. */
export const GRAPH_API_VERSION = "v20.0";

/** The fixed words WhatsApp messages use. Exported so tests and docs quote the real text. */
export const WHATSAPP_WORDS = {
  skipWord: "skip",
  acceptWord: "ok",
  cancelWord: "cancel",
  cancelled: "Okay, I've cancelled that.",
  noFilesNow: "I can't take files right now.",
  noStickers: "I can't use stickers. Please send a photo or a document instead.",
  listButton: "Choose",
  linkFallbackJoin: ": ",
} as const;

/** Most characters Meta accepts in the title of a reply button. */
export const BUTTON_TITLE_MAX = 20;
/** Most reply buttons Meta accepts in one message. */
export const BUTTON_COUNT_MAX = 3;
/** Most characters Meta accepts in a list row title. */
export const ROW_TITLE_MAX = 24;
/** Most characters Meta accepts in a list row description. */
export const ROW_DESCRIPTION_MAX = 72;
/** Most rows Meta accepts in one list message. */
export const LIST_ROW_MAX = 10;
/** Most characters Meta accepts in the text of a URL button. */
export const URL_BUTTON_TEXT_MAX = 20;
/** Most characters of a message body we send in one interactive message (Meta's cap is higher for
 *  lists, but this is the smallest cap of the kinds we use, so one limit fits all). */
export const BODY_MAX = 1024;

/** How an `options` block is drawn. */
export type OptionsPresentation = "buttons" | "list" | "text";

/**
 * Chooses how an options question is drawn, never cutting anything off silently:
 * - `buttons`: up to 3 single-choice options whose labels fit a button;
 * - `list`: up to 10 single-choice options whose labels fit a row;
 * - `text`: numbered lines, for everything else (more than 10 options, a label too long for a
 *   row, or `multiple`, because WhatsApp has no multi-select control).
 *
 * @param block - The options question.
 * @returns The presentation.
 */
export function presentOptions(block: OptionsBlock): OptionsPresentation {
  if (block.multiple) return "text";
  const options = block.options;
  if (options.length <= BUTTON_COUNT_MAX && options.every((option) => option.label.length <= BUTTON_TITLE_MAX)) return "buttons";
  if (options.length <= LIST_ROW_MAX && options.every((option) => option.label.length <= ROW_TITLE_MAX)) return "list";
  return "text";
}

/**
 * A question's label with its optional muted `hint` on the line below. WhatsApp has no muted
 * style, so the hint is simply its own line.
 *
 * @param label - The question's label.
 * @param hint - The block's optional `hint`.
 * @returns `label`, or `label`, a newline and `hint`.
 */
export function withHint(label: string, hint?: string): string {
  // Colours, badges and headings do not exist on WhatsApp: the markup is turned into its marks.
  return richTextToWhatsApp(hint ? `${label}\n${hint}` : label);
}

/**
 * The numbered text of an options question: the label (with its optional `hint` under it), one
 * "1. Option" line per option (with its description in brackets), and how to answer.
 *
 * @param block - The options question.
 * @returns The message body.
 */
export function numberedOptionsText(block: OptionsBlock): string {
  const lines = block.options.map((option, index) => `${index + 1}. ${option.label}${option.description ? ` (${option.description})` : ""}`);
  const howTo = block.multiple ? "Reply with the numbers, for example 1, 3." : "Reply with a number.";
  const optional = block.required === false ? ` Or reply ${WHATSAPP_WORDS.skipWord}.` : "";
  const prefilled = defaultNote(block);
  return `${withHint(block.label, block.hint)}\n${lines.join("\n")}\n${howTo}${prefilled ? ` ${prefilled}` : ""}${optional}`;
}

/**
 * The text sent for a `text_input` question: the label plus, in plain words, what is expected and
 * how to get out of it. A button or list question needs no hint (the controls explain themselves).
 *
 * @param block - The question.
 * @returns The message body.
 */
export function textInputText(block: TextInputBlock): string {
  const parts: string[] = [withHint(block.label, block.hint)];
  const format = describeTextFormat(block);
  if (format) parts.push(format);
  const prefilled = defaultNote(block);
  if (prefilled) parts.push(prefilled);
  parts.push(exitHint(block.required !== false));
  return parts.join("\n");
}

/**
 * The prefilled answer of a question, as a sentence, or `undefined` when it has none. Text
 * channels cannot pre-fill a box, so the visitor is told the suggested answer and that replying
 * `ok` accepts it (see `interpretReply`).
 *
 * @param block - A `text_input` or `options` question.
 * @returns For example `Suggested: 560001. Reply ok to use it.`
 */
export function defaultNote(block: TextInputBlock | OptionsBlock): string | undefined {
  const value = block.defaultValue;
  if (value === undefined || value === "") return undefined;
  // A choice is shown by its labels, not by the values the server uses.
  const shown =
    block.kind === "text_input"
      ? String(value)
      : [value].flat().map((v) => block.options.find((o) => o.value === v)?.label ?? v).join(", ");
  return shown === "" ? undefined : `Suggested: ${shown}. Reply ${WHATSAPP_WORDS.acceptWord} to use it.`;
}

/**
 * The text sent for an `attachment_request`: the label, what kind of file and how big, and how to
 * skip. Files go in one message each on WhatsApp, so a `multiple` request says "one at a time".
 *
 * @param block - The question.
 * @returns The message body.
 */
export function attachmentRequestText(block: AttachmentRequestBlock): string {
  const parts: string[] = [withHint(block.label, block.hint)];
  const limits: string[] = [`Send ${describeAccept(block.accept)}`];
  const maxSizeMB = block.validations?.maxSizeMB;
  if (maxSizeMB !== undefined) limits.push(`up to ${maxSizeMB} MB`);
  if (block.multiple) limits.push("one file per message");
  parts.push(`${limits.join(", ")}.`);
  parts.push(exitHint(block.required !== false));
  return parts.join("\n");
}

/**
 * The text sent with a `location_request`: the label and how to get out. Meta draws its own
 * "Send location" button under the message, so nothing needs to say how to share. A visitor who
 * would rather type an address can just do so; in LLM mode that is read as an ordinary message.
 *
 * @param block - The question.
 * @returns The message body.
 */
export function locationRequestText(block: LocationRequestBlock): string {
  return `${withHint(block.label, block.hint)}\n${exitHint(block.required !== false)}`;
}

/** "Reply cancel to stop." or "Optional: reply skip to skip, or cancel to stop." */
function exitHint(required: boolean): string {
  return required
    ? `Reply ${WHATSAPP_WORDS.cancelWord} to stop.`
    : `Optional: reply ${WHATSAPP_WORDS.skipWord} to skip, or ${WHATSAPP_WORDS.cancelWord} to stop.`;
}

/** The expected format of a text answer in a few plain words, or `""` when nothing is special. */
function describeTextFormat(block: TextInputBlock): string {
  const v = block.validations;
  const bits: string[] = [];
  if (block.inputType === "email") bits.push("an email address");
  else if (block.inputType === "tel") bits.push("a phone number");
  else if (block.inputType === "number") bits.push("a number");
  else if (block.inputType === "url") bits.push("a web address");
  else if (block.inputType === "date") bits.push("a date");
  const range: string[] = [];
  if (v?.min !== undefined) range.push(`at least ${v.min}`);
  if (v?.max !== undefined) range.push(`at most ${v.max}`);
  const rangeText = range.length > 0 ? ` (${range.join(", ")})` : "";
  return bits.length > 0 ? `Please send ${bits[0]}${rangeText}.` : range.length > 0 ? `Length or value: ${range.join(", ")}.` : "";
}

/** The block kinds that ask the visitor for something (the same set the server remembers). */
export type QuestionBlock = TextInputBlock | OptionsBlock | AttachmentRequestBlock | LocationRequestBlock | FormBlock;

/**
 * Narrows a `ui` block to a question we should remember as waiting for an answer.
 *
 * @param block - Any block.
 * @returns True for `text_input`, `options`, `attachment_request`, `location_request` and `form`.
 */
export function isQuestion(block: UiBlock): block is QuestionBlock {
  return (
    block.kind === "text_input" ||
    block.kind === "options" ||
    block.kind === "attachment_request" ||
    block.kind === "location_request" ||
    block.kind === "form"
  );
}

/** The ways one inbound message can be read against the question that is waiting. */
export type InterpretedReply =
  /** Run a turn with this message. `answer` marks it as the answer to the waiting question.
   *  `location` is the place the visitor shared, when the message was a location. */
  | {
      kind: "turn";
      content: string;
      selection?: { value: string | string[] };
      location?: LocationAnswer;
      form?: FormAnswer;
      answer: boolean;
    }
  /** Forget the waiting question; no answer was given. */
  | { kind: "cancel" }
  /** Say `message` and run no turn (a file nobody asked for, a sticker, a wrong file type). */
  | { kind: "refuse"; message: string };

/** What `interpretReply` needs to know about the inbound message. */
export interface ReplyInput {
  /** Typed text, a caption, or the title of a tapped button/row. */
  text?: string;
  /** Set when a button or list row was tapped: the option `value` we put on it. */
  selectionValue?: string;
  /** Set when the message carries a file. `type` is WhatsApp's own message type ("image",
   *  "document", "audio", "video" or "sticker"). */
  media?: { mimeType: string; type?: string };
  /** Set when the message is a WhatsApp location (a shared place). Already range-checked. */
  location?: LocationAnswer;
  /** Set when the message is a submitted WhatsApp Flow: its answers by field name. */
  form?: FormAnswer;
}

/**
 * Reads one inbound message against the question the conversation is waiting on.
 *
 * Rules:
 * - A tap is always an answer.
 * - "cancel" ends the waiting question; "skip" answers an optional one with nothing.
 * - Options: a reply of numbers ("3", "1, 3") or an exact option label becomes the option value(s).
 *   A numbered reply that cannot be mapped (a number out of range) is still sent as an answer so
 *   the server refuses it with the reason. Other text is a normal message, not an answer.
 * - Text input: any typed text is the answer.
 * - Attachment request: a file of an accepted type is the answer; one of another type is refused.
 * - A shared location answers a waiting location request; otherwise it is a normal message that
 *   carries the place. Typed words under a location request are a normal message (an address).
 * - A submitted Flow answers a waiting form (`message.form`); typed words under a form are a normal
 *   message, and "skip" (when the form is optional) and "cancel" work as for other questions.
 * - A file with no attachment request waiting is refused, and a sticker never counts.
 * - Anything else is a normal message.
 *
 * @param input - The inbound message.
 * @param pending - The question we last sent, if still waiting.
 * @returns How to treat the message.
 */
export function interpretReply(input: ReplyInput, pending: QuestionBlock | undefined): InterpretedReply {
  const text = input.text?.trim() ?? "";
  const word = text.toLowerCase();

  // A shared place is never text and never a file. It answers a waiting location request; sent
  // with nothing asked (or while another kind of question waits) it is an ordinary message that
  // carries the place, which an LLM server can use and a guided one simply does not match.
  if (input.location) {
    return { kind: "turn", content: text, location: input.location, answer: pending?.kind === "location_request" };
  }

  // A submitted Flow is structured answers, never text. It answers a waiting form; with none
  // waiting (the form expired, or an old Flow was opened again) it is still passed on, as an
  // ordinary message the server does not hold to any rules.
  if (input.form) {
    return { kind: "turn", content: "", form: input.form, answer: pending?.kind === "form" };
  }

  if (input.media) {
    if (input.media.type === "sticker") return { kind: "refuse", message: WHATSAPP_WORDS.noStickers };
    if (pending?.kind !== "attachment_request") return { kind: "refuse", message: WHATSAPP_WORDS.noFilesNow };
    if (!mimeMatchesAccept(pending.accept, input.media.mimeType)) {
      return { kind: "refuse", message: `That file type isn't accepted. Please send ${describeAccept(pending.accept)}.` };
    }
    return { kind: "turn", content: text, answer: true };
  }

  // A tap is an answer whatever else is going on: the visitor chose something we offered. A stale
  // button (its question already answered) simply finds no waiting question server-side.
  if (input.selectionValue !== undefined) {
    return { kind: "turn", content: text, selection: { value: input.selectionValue }, answer: true };
  }

  if (pending === undefined) return { kind: "turn", content: text, answer: false };

  if (word === WHATSAPP_WORDS.cancelWord) return { kind: "cancel" };
  if (word === WHATSAPP_WORDS.skipWord && pending.required === false) return { kind: "turn", content: "", answer: true };

  // `ok` takes the suggested answer of a question that has one. Anything else typed is the answer.
  if (word === WHATSAPP_WORDS.acceptWord) {
    if (pending.kind === "text_input" && pending.defaultValue !== undefined && pending.defaultValue !== "") {
      return { kind: "turn", content: String(pending.defaultValue), answer: true };
    }
    if (pending.kind === "options" && pending.defaultValue !== undefined && pending.defaultValue.length > 0) {
      const values = [pending.defaultValue].flat();
      const labels = values.map((v) => pending.options.find((o) => o.value === v)?.label ?? v);
      return { kind: "turn", content: labels.join(", "), selection: { value: pending.multiple ? values : values[0] }, answer: true };
    }
  }

  switch (pending.kind) {
    case "text_input":
      return { kind: "turn", content: text, answer: true };
    case "options":
      return interpretOptionsReply(text, pending);
    default:
      // An attachment request answered with words, or a question kind we do not read specially.
      return { kind: "turn", content: text, answer: false };
  }
}

/** Reads a typed reply to an options question: numbers, then an exact label, else a normal message. */
function interpretOptionsReply(text: string, block: OptionsBlock): InterpretedReply {
  // Numbers only make sense when the options were drawn as a numbered list.
  if (presentOptions(block) === "text" && /^[\d\s,.;]+$/.test(text) && /\d/.test(text)) {
    const picked = text
      .split(/[\s,.;]+/)
      .filter((part) => part !== "")
      .map((part) => Number(part));
    const values = picked.map((n) => block.options[n - 1]?.value);
    const allValid = values.every((value): value is string => value !== undefined);
    if (allValid) {
      // Several numbers only mean something for a `multiple` question; a repeated number counts once.
      if (block.multiple) return { kind: "turn", content: text, selection: { value: [...new Set(values)] }, answer: true };
      if (values.length === 1) return { kind: "turn", content: text, selection: { value: values[0] as string }, answer: true };
    }
    // Looks like a pick but cannot be mapped (out of range, or several numbers for a single
    // choice): hand it over as an answer so the server refuses it and asks again.
    return { kind: "turn", content: text, answer: true };
  }

  // An exact label (any presentation): "Yes" for the button titled "Yes".
  const wanted = text.toLowerCase();
  const byLabel = block.options.find((option) => option.label.toLowerCase() === wanted);
  if (byLabel) return { kind: "turn", content: text, selection: { value: block.multiple ? [byLabel.value] : byLabel.value }, answer: true };

  return { kind: "turn", content: text, answer: false };
}
