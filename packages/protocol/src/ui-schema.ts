import { validateAnswer } from "./validate-answer.js";
/**
 * Deliberately generic, not enumerated to the field level. "Ask for a pincode" or "ask for
 * gender" are instances of TextInputBlock/OptionsBlock, never first-class schema entries —
 * adding a new kind of question an agent might ask should never require a protocol change.
 */

/**
 * The rules an answer must pass, one flat object shared by every input block (`text_input`,
 * `options`, `attachment_request`) so a flow or tool author learns one shape. Every key is
 * optional, and which keys apply depends on the block:
 *
 * - `text_input`: `min`/`max` (a number for `"number"`/`"range"`, an ISO string for the date and
 *   time types), `step` (`"number"`/`"range"`), `minLength`/`maxLength`, `pattern`.
 * - `options` with `multiple`: `min`/`max` are the fewest and most choices.
 * - `attachment_request`: `min`/`max` are the fewest and most files, `maxSizeMB` the size cap of
 *   one file.
 *
 * The widget uses the same rules to keep Submit disabled until the answer passes, and a server
 * re-checks the answer against the block it sent (`validateAnswer`), so the rules are enforced
 * even when a client skips its own checks.
 */
export interface Validations {
  /** JS-regex source, no delimiters or flags (e.g. `"^[0-9]{6}$"`). Matched against the whole
   *  answer, the same way the native `pattern` attribute is. Text inputs only. */
  pattern?: string;
  /** Lowest value (number/date/time text inputs) or fewest choices/files (options, uploads). */
  min?: number | string;
  /** Highest value (number/date/time text inputs) or most choices/files (options, uploads). */
  max?: number | string;
  /** Step between valid values, counted from `min` (or 0). `"number"`/`"range"` only. */
  step?: number;
  /** Fewest characters. Text-like inputs only. */
  minLength?: number;
  /** Most characters. Text-like inputs only. */
  maxLength?: number;
  /** Largest size of one file, in MB. Uploads only. Enforced by the widget before the file is
   *  accepted, and by the server against the declared size. */
  maxSizeMB?: number;
}

export interface TextInputBlock {
  kind: "text_input";
  label: string;
  /** Optional muted second line under the label: guidance, an example or why it is asked. Plain
   *  text; the widget draws it smaller and muted, text-only channels append it as its own line. */
  hint?: string;
  placeholder?: string;
  /**
   * Rendering/keyboard hint only — never a server-side validation guarantee, the same way HTML
   * `<input type>` isn't one. Most values map straight onto the matching native
   * `<input type="...">` (its picker/keyboard/browser-native validation included for free), with
   * three widget-only exceptions the raw HTML input types can't express on their own:
   * `"multiline"` renders a resizable textarea instead of a single-line field (a "large text"
   * answer, e.g. "describe the issue"); `"mobile"` renders a single field pre-configured for a
   * 10-digit Indian mobile number (`[6-9]XXXXXXXXX`, overridable via `pattern`/`maxLength`/
   * `minLength` below) since bare `type="tel"` has no built-in shape validation at all; `"tel"`
   * itself renders as two side-by-side fields (a short country/STD code + the number) rather
   * than one, because that's how a phone number is actually entered — both fields still combine
   * into the single string value this block's answer submits. Omitted/`"text"` is the original
   * single-line behavior — additive field, existing widgets that don't read it keep working
   * exactly as before (see `## Protocol versioning & compatibility`).
   */
  inputType?: "text" | "multiline" | "number" | "date" | "month" | "week" | "time" | "range" | "email" | "tel" | "mobile" | "url";
  /** Whether an answer must be given before the widget enables Submit (and before a server
   *  accepts it). Default `true`; `false` lets the user submit an empty answer, and the other
   *  rules are then only checked when something was typed. */
  required?: boolean;
  /** Pre-filled value. A string, or a number for `"number"`/`"range"`. The user can still change
   *  it, and it is checked against `validations` like any typed answer. */
  defaultValue?: string | number;
  /** The rules the answer must pass, see `Validations`. For a text input: `min`/`max` (a number
   *  for `"number"`/`"range"`, an ISO string for the date and time types), `step`, `minLength`,
   *  `maxLength` and `pattern`. */
  validations?: Validations;
}

export interface OptionsBlock {
  kind: "options";
  label: string;
  /** Optional muted second line under the label: guidance, an example or why it is asked. Plain
   *  text; the widget draws it smaller and muted, text-only channels append it as its own line. */
  hint?: string;
  options: Array<{
    label: string;
    value: string;
    /** Optional muted second line rendered under the label (e.g. a one-sentence explanation of
     *  the choice). Additive: a widget that predates this field simply doesn't show it. */
    description?: string;
  }>;
  /** Lets the user pick more than one option. The answer is then an array of option values. */
  multiple?: boolean;
  /**
   * How the widget draws the choices. Omitted or `"list"` is the original behaviour: one button
   * (radio-shaped) per option that submits on tap, or checkboxes with a Confirm button when
   * `multiple`. `"select"` shows a dropdown with its own Submit button, single or multiple (a
   * multi dropdown shows the picked options as removable pills), so the user can review the answer
   * before sending it. Use it for a long list that would otherwise need many buttons. It is a
   * rendering hint only, the answer is the same (the chosen option values). A widget or channel
   * that does not know the field (older widgets, WhatsApp) simply keeps drawing the list, and an
   * option's `description` is not shown inside a dropdown.
   */
  display?: "list" | "select";
  /** Adds a search box to a `"select"` dropdown (a combobox) that filters the options as the
   *  user types. Ignored for `"list"`. */
  searchable?: boolean;
  /** Whether a choice must be made before Submit is enabled. Default `true`. */
  required?: boolean;
  /** Pre-selected value, or values when `multiple`. Must be the `value` of an option. */
  defaultValue?: string | string[];
  /** Rules for the answer. With `multiple`, `min`/`max` are the fewest and most choices. */
  validations?: Validations;
}

/** Coarse categories cover the common case; an explicit list covers precision — same
 *  "generic + escape hatch" shape as the rest of this schema. */
export type AttachmentAccept = "image" | "pdf" | "text" | "audio" | "video" | "any" | string[];

/**
 * Asks the widget to merge several picked images into ONE image file before upload (e.g. "send
 * the front and back of a card as a single picture"). Lives in the protocol package, not
 * `@sentix-ai/types`, because it travels on the wire inside `AttachmentRequestBlock`; the types
 * package re-exports it for flow authors. Every field is a hint the widget honors best-effort;
 * a backend must never assume the merge happened (it re-verifies whatever file arrives).
 */
export interface ImageCombineOptions {
  /** Most images that may be merged into the single output file. */
  maxFiles: number;
  /** Output encoding; the widget defaults to `"webp"`. Deliberately bypasses the widget's usual
   *  AVIF-first preference: the requested format wins. */
  format?: "webp" | "jpeg";
  /** Encoder quality in the range 0-1. The widget picks a sensible default when omitted. */
  quality?: number;
  /** Lay the images side by side (`"horizontal"`) or stacked (`"vertical"`). Default
   *  `"vertical"`. */
  direction?: "horizontal" | "vertical";
  /** Gap between images, in output pixels; a thin divider line is drawn inside it. */
  gap?: number;
  /** Draw "1.", "2.", ... labels on each image. */
  numbered?: boolean;
}

export interface AttachmentRequestBlock {
  kind: "attachment_request";
  label: string;
  /** Optional muted second line under the label: guidance, an example or why it is asked. Plain
   *  text; the widget draws it smaller and muted, text-only channels append it as its own line. */
  hint?: string;
  accept: AttachmentAccept;
  /** Lets the user pick more than one file. Without it exactly one file is accepted. */
  multiple?: boolean;
  /** Whether at least one file must be picked before Submit is enabled. Default `true`. */
  required?: boolean;
  /**
   * Limits on the files, same object the other inputs use: `max` caps how many files a `multiple`
   * selection accepts (ignored when `multiple` is falsy, already capped at 1), `min` is the
   * fewest, and `maxSizeMB` is the per-file size cap, enforced client-side before the file is
   * accepted into the selection. `maxSizeMB` has the same unit as the widget-wide
   * `AttachmentsFeatureConfig.maxSizeMB` default but is settable per request, since a photo and a
   * warranty PDF don't need the same ceiling.
   */
  validations?: Validations;
  /** When present, the widget merges the picked images (up to `combine.maxFiles`) into one
   *  image and uploads that single file. Non-image files are refused client-side. Additive:
   *  an older widget ignores it and uploads the files individually. */
  combine?: ImageCombineOptions;
}

/**
 * A place the user shared as the answer to a `location_request`. Travels on the message as
 * `UserMessage.location`. Coordinates are decimal degrees (WGS 84), the same as the browser's
 * geolocation and WhatsApp's location message.
 */
export interface LocationAnswer {
  /** Degrees north of the equator, -90 to 90. */
  latitude: number;
  /** Degrees east of the prime meridian, -180 to 180. */
  longitude: number;
  /** A name for the place (WhatsApp sends one when the user picks a venue). Optional. */
  name?: string;
  /** A street address for the place. Optional. */
  address?: string;
}

/** Longest `name` or `address` a `LocationAnswer` may carry. Both are visitor-supplied text, so
 *  they are capped like any other answer text. */
export const MAX_LOCATION_TEXT_LENGTH = 300;

/**
 * Asks the user to share where they are (or a place they pick), e.g. "Where should we deliver?".
 * It is a question like the other input blocks: it waits for an answer, can be `required: false`,
 * and the answer is checked by the server against THIS block (`validateAnswer`).
 *
 * How it is drawn depends on the channel: the web widget shows a card with a "Share my location"
 * button (the browser's geolocation) and a typed-address fallback; WhatsApp sends its own location
 * request message with a built-in "Send location" button. The answer is `message.location`.
 *
 * Coordinates are personal data: the framework keeps them out of its own logs and events, and a
 * server only passes them to the model as part of the conversation.
 */
export interface LocationRequestBlock {
  kind: "location_request";
  /** What the question says, e.g. "Where should we deliver?". */
  label: string;
  /** Optional muted second line under the question: guidance, an example or why it is asked. Plain
   *  text; the widget draws it smaller and muted, text-only channels append it as its own line. */
  hint?: string;
  /** Whether a location must be shared before Submit is enabled (and before a server accepts it).
   *  Default `true`; `false` lets the user skip. */
  required?: boolean;
}

/**
 * One question inside a `form` block: an ordinary `text_input` or `options` block plus the `key`
 * its answer is stored under. Keys are identifiers (`FORM_KEY_PATTERN`) so they are valid on every
 * channel, including as the names of WhatsApp Flow inputs.
 */
export type FormField = (TextInputBlock | OptionsBlock) & { key: string };

/** The answers of a form, by field `key`: a string, or an array of strings for a `multiple`
 *  options field. Travels on the message as `UserMessage.form`. */
export type FormAnswer = Record<string, string | string[]>;

/** What a form field `key` must look like. Starts with a letter so it is a safe identifier
 *  everywhere (a Meta Flow input name, an object key in a model-facing line). */
export const FORM_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** Most fields one form may have. WhatsApp allows 50 components per screen and the form needs one
 *  of them for its Submit button, with room to spare for helper components. */
export const MAX_FORM_FIELDS = 30;

/**
 * Asks several questions at once and takes the answers in one step, e.g. a booking form. Like the
 * other question blocks it waits for an answer, can be `required: false`, and the answer
 * (`message.form`) is checked by the server against THIS block (`validateAnswer`): each field
 * against its own rules.
 *
 * How it is drawn: the web widget shows one card with every field and a single Submit. WhatsApp
 * shows it as a Meta Flow (a native in-app form): the server builds and publishes the Flow from
 * `fields` (needs `whatsapp.businessAccountId`), or sends the Flow you built in Meta's builder when
 * `flowId` is set. A `flowId` form has no `fields` the server can check against, so it is only
 * available on WhatsApp and its answers are passed on as they came.
 *
 * WhatsApp Flows cannot show every field: use `text_input` (any `inputType`; a date uses the date
 * picker, a multiline one the large text box) and `options` (`multiple` up to 20 options, single up
 * to 200). A form that cannot be built as a Flow goes out as a plain list of questions instead.
 */
export interface FormBlock {
  kind: "form";
  /** What the form is for, e.g. "Book a visit". Shown above the form, and on WhatsApp as the
   *  message that carries the "Fill in" button. */
  label: string;
  /** Optional muted second line under the form title: guidance, an example or why it is asked. Plain
   *  text; the widget draws it smaller and muted, text-only channels append it as its own line. */
  hint?: string;
  /** The questions, each with its own `key`. At least one of `fields` and `flowId` is needed. */
  fields?: FormField[];
  /** Id of a Flow published in your own Meta account. Used as is; the answers come back unchecked. */
  flowId?: string;
  /** The text of the button that opens the form on WhatsApp (about 30 characters at most).
   *  Default "Fill in the form". */
  cta?: string;
  /** Whether the form must be filled in. Default `true`; `false` lets the user skip it. */
  required?: boolean;
}

/**
 * A tappable button that navigates somewhere (e.g. a login page) instead of answering a
 * question. It is an offer, not a question: it never locks the composer and never counts as an
 * unanswered block. The widget opens only `https:` URLs and same-origin relative paths, always
 * with `rel="noopener noreferrer"`; anything else is not rendered as a link. This type does not
 * itself imply the URL is safe, same stance as `DownloadArtifactBlock.url`.
 */
export interface LinkButtonBlock {
  kind: "link_button";
  label: string;
  url: string;
  /** Open in a new tab (default `true`). */
  newTab?: boolean;
  /** How the link is drawn: `"button"` (default) is a filled button, `"text"` is an ordinary
   *  text link inline in the conversation. */
  display?: "button" | "text";
}

/** Longest `url` or `poster` a media block may carry, in characters. */
export const MAX_MEDIA_URL_LENGTH = 2048;
/** Most media blocks one message node or one action result may show. Keeps a node a screen, not a gallery. */
export const MAX_MEDIA_PER_RESULT = 10;
/** Longest `caption` of a media block, in characters. */
export const MAX_MEDIA_CAPTION_LENGTH = 300;
/** Longest `fallback` text of a media block, in characters. */
export const MAX_MEDIA_FALLBACK_LENGTH = 1000;

/**
 * A picture or a video shown in the conversation, with an optional caption. It is not a question:
 * it never waits for an answer, never locks the composer and never counts as an unanswered block
 * (same stance as `LinkButtonBlock`).
 *
 * - `type: "image"`: a picture at `url`.
 * - `type: "video"`: a video file at `url` (for example `.mp4`), or a page of a video provider the
 *   widget knows how to embed (YouTube and Vimeo by default; a host can add its own).
 *
 * `url` and `poster` must be `https` (see `isHttpsMediaUrl`). The server never fetches them; the
 * viewer's browser (or, on WhatsApp, Meta) does. A block that fails these checks is not sent: the
 * flow's `fallback` text (or the caption) goes out instead, so the viewer still gets the link.
 * `fallback` is also what an older widget or a channel that cannot show media falls back to.
 */
export interface MediaBlock {
  kind: "media";
  type: "image" | "video";
  url: string;
  /** Short text shown with the media (and used as the image's alternative text). */
  caption?: string;
  /** A still picture shown before a video is played. `https` only. */
  poster?: string;
  /** Plain text for places that cannot show the media: an older widget, a channel without media
   *  support, or a media file that failed to load. May contain the link. */
  fallback?: string;
}

/**
 * Whether `value` is a URL the media block may carry: an absolute `https` URL, at most
 * `MAX_MEDIA_URL_LENGTH` characters, with no user name or password, and no whitespace or control
 * characters (which browsers normalise in surprising ways). Relative paths are refused on purpose:
 * unlike a link, a media URL is fetched by the viewer's client or by a third party (Meta), so it
 * must name its host.
 *
 * @param value The candidate URL.
 * @returns `true` when it is acceptable.
 */
export function isHttpsMediaUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_MEDIA_URL_LENGTH) return false;
  if (/[\u0000-\u0020\u007f\\]/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.username === "" && parsed.password === "" && parsed.hostname !== "";
  } catch {
    return false;
  }
}

/**
 * May only be produced from tool output, never the model's freeform text — enforced by the
 * Execution/Security Gateway's output validation, not by this type. The framework treats `url`
 * as an opaque customer-provided destination: this type does not imply the URL is safe,
 * private, authenticated, or same-origin.
 */
export interface DownloadArtifactBlock {
  kind: "download_artifact";
  filename: string;
  mimeType: string;
  size: number;
  url: string;
}

/**
 * Not a user-facing card like the other three known kinds — the widget special-cases this one
 * (`apps/ui/src/widget.ts`'s `handleStreamMessage`) and never renders it as an interactive
 * `ui_block` transcript item at all. Same tool-output-only trust boundary as `download_artifact`
 * (the Execution/Security Gateway is the enforcement point, `extractUiBlock`/`isUiBlock` below)
 * — it exists specifically so a corrupted/malicious `attachmentId` can't be used to trigger an
 * unwanted silent re-upload: only a tool's own structured output can produce this block, never
 * the model's freeform text.
 *
 * `attachmentId` must match an id the widget actually retained an original for (see
 * `AttachmentMetadata.original` on `request.ts`) — the widget silently ignores this block if it
 * doesn't recognize the id (already evicted, or the tool hallucinated one), same "no-op on an
 * unrecognized reference" stance `processAttachment`'s own unknown-id fallback takes.
 */
export interface RequestOriginalAttachmentBlock {
  kind: "request_original_attachment";
  attachmentId: string;
}

export type KnownUiBlock =
  | TextInputBlock
  | OptionsBlock
  | AttachmentRequestBlock
  | LocationRequestBlock
  | FormBlock
  | DownloadArtifactBlock
  | RequestOriginalAttachmentBlock
  | LinkButtonBlock
  | MediaBlock;

/** A widget encountering an unrecognized `kind` renders a safe fallback rather than crashing —
 *  see the Protocol versioning & compatibility decision. This is that fallback's wire shape. */
export interface UnknownUiBlock {
  kind: string;
  [key: string]: unknown;
}

export type UiBlock = KnownUiBlock | UnknownUiBlock;

const KNOWN_UI_BLOCK_KINDS = new Set<string>([
  "text_input",
  "options",
  "attachment_request",
  "location_request",
  "form",
  "download_artifact",
  "request_original_attachment",
  "link_button",
  "media",
]);

/** Rule fields a `text_input` carried before `validations` existed. Refused by `isUiBlock`. */
const LEGACY_TEXT_INPUT_KEYS = ["min", "max", "step", "minLength", "maxLength", "pattern"];

/** Limit fields an `attachment_request` carried before `validations` existed. Refused by
 *  `isUiBlock`: `maxFiles` is now `validations.max`, `maxSizeMB` is `validations.maxSizeMB`. */
const LEGACY_ATTACHMENT_KEYS = ["maxFiles", "maxSizeMB"];

/** True when `obj` has at least one of `keys` as an own property with a defined value. */
function hasAnyKey(obj: Record<string, unknown>, keys: string[]): boolean {
  return keys.some((key) => obj[key] !== undefined);
}

/** True for an absent field or a real boolean (an optional flag such as `required`). */
function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

/**
 * Shape check for a block's `validations`: absent, or an object whose present keys have the right
 * types. A `pattern` must also compile, so a typo in a regex fails when the block is produced
 * instead of at the user's keyboard.
 */
function isValidationsShape(value: unknown): boolean {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const isNumber = (x: unknown) => x === undefined || (typeof x === "number" && Number.isFinite(x));
  if (r.pattern !== undefined) {
    if (typeof r.pattern !== "string") return false;
    try {
      new RegExp(r.pattern);
    } catch {
      return false;
    }
  }
  return (
    (r.min === undefined || typeof r.min === "string" || isNumber(r.min)) &&
    (r.max === undefined || typeof r.max === "string" || isNumber(r.max)) &&
    isNumber(r.step) &&
    isNumber(r.minLength) &&
    isNumber(r.maxLength) &&
    isNumber(r.maxSizeMB)
  );
}

/** True for a non-null, non-array object. */
function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Block kinds that carry the optional muted `hint` line. */
const HINT_BLOCK_KINDS: ReadonlySet<string> = new Set([
  "text_input",
  "options",
  "attachment_request",
  "location_request",
  "form",
]);

/**
 * Runtime shape guard for a `UiBlock` value, used by the Execution/Security Gateway
 * (`apps/api/src/gateway/execution-gateway.ts`'s `extractUiBlock`) as the enforcement point for
 * "a `ui` block may only originate from tool output, never the model's freeform text"
 * (the design doc → "## Attachments", stated most explicitly for `download_artifact`).
 *
 * Checks *shape* only, never semantics or safety — e.g. it confirms `download_artifact.url` is
 * a non-empty string, never that the URL itself is safe to hand to a client. Same "gateway
 * validated the shape" vs. "gateway says this is safe" distinction that section draws
 * explicitly: only the first is this function's job.
 *
 * A `kind` outside the known values still passes — matching `UnknownUiBlock`'s own
 * forward-compatibility contract (a widget encountering an unrecognized `kind` renders a safe
 * fallback rather than crashing, so the Gateway has no reason to be stricter than the widget it
 * protects).
 */
export function isUiBlock(value: unknown): value is UiBlock {
  if (typeof value !== "object" || value === null) return false;
  const kind = (value as { kind?: unknown }).kind;
  if (typeof kind !== "string") return false;
  if (!KNOWN_UI_BLOCK_KINDS.has(kind)) return true;

  const v = value as Record<string, unknown>;
  // `hint` is optional on every question block, but when present it must be a string.
  if (HINT_BLOCK_KINDS.has(kind) && v.hint !== undefined && typeof v.hint !== "string") return false;
  switch (kind) {
    case "text_input": {
      const shapeOk =
        typeof v.label === "string" &&
        // The flat rule fields moved into `validations`. Refusing them (instead of silently
        // ignoring them) tells a tool author who has not migrated that the rule is not applied.
        !hasAnyKey(v, LEGACY_TEXT_INPUT_KEYS) &&
        isOptionalBoolean(v.required) &&
        (v.defaultValue === undefined || typeof v.defaultValue === "string" || typeof v.defaultValue === "number") &&
        isValidationsShape(v.validations);
      if (!shapeOk) return false;
      // A prefilled answer is shown as if the visitor had typed it, so it has to pass the block's
      // own rules (pattern, length, range, input type). A default that fails would put an
      // already-invalid value in the box. A blank default is just "no default". `required` is
      // forced on so only the value itself is judged.
      const prefill = v.defaultValue;
      if (prefill === undefined || (typeof prefill === "string" && prefill.trim() === "")) return true;
      return validateAnswer({ ...(v as unknown as TextInputBlock), required: true }, prefill) === null;
    }
    case "options": {
      const optionValues: string[] = [];
      const optionsOk =
        typeof v.label === "string" &&
        Array.isArray(v.options) &&
        v.options.every((option) => {
          const o = option as Record<string, unknown> | null;
          if (
            typeof o !== "object" ||
            o === null ||
            typeof o.label !== "string" ||
            typeof o.value !== "string" ||
            // `description` is optional, but when present it must be a string.
            (o.description !== undefined && typeof o.description !== "string")
          ) {
            return false;
          }
          optionValues.push(o.value);
          return true;
        });
      if (!optionsOk) return false;

      // The default must be something the user could actually pick: one option value, or an
      // array of them when the block is `multiple`. An unknown default would pre-fill a choice
      // the widget cannot show and the server would then reject.
      const defaults = v.defaultValue;
      const defaultOk =
        defaults === undefined ||
        (typeof defaults === "string" && optionValues.includes(defaults)) ||
        (Array.isArray(defaults) && defaults.every((d) => typeof d === "string" && optionValues.includes(d)));

      // A single-choice block holds one value, and a `multiple` one cannot start with more picks
      // than its own `validations.max` allows (fewer than `min` is fine: the visitor adds more).
      const prefillCount = Array.isArray(defaults) ? defaults.length : 0;
      const prefillShapeOk =
        v.multiple === true
          ? !(isRecord(v.validations) && v.validations.max !== undefined && prefillCount > Number(v.validations.max))
          : !Array.isArray(defaults);

      return (
        defaultOk &&
        prefillShapeOk &&
        isOptionalBoolean(v.multiple) &&
        isOptionalBoolean(v.searchable) &&
        isOptionalBoolean(v.required) &&
        (v.display === undefined || v.display === "list" || v.display === "select") &&
        isValidationsShape(v.validations)
      );
    }
    case "attachment_request":
      return (
        typeof v.label === "string" &&
        (typeof v.accept === "string" || Array.isArray(v.accept)) &&
        !hasAnyKey(v, LEGACY_ATTACHMENT_KEYS) &&
        isOptionalBoolean(v.multiple) &&
        isOptionalBoolean(v.required) &&
        isValidationsShape(v.validations) &&
        // `combine` is optional; when present it must at least carry a positive numeric maxFiles.
        (v.combine === undefined ||
          (typeof v.combine === "object" &&
            v.combine !== null &&
            typeof (v.combine as Record<string, unknown>).maxFiles === "number" &&
            ((v.combine as Record<string, unknown>).maxFiles as number) > 0))
      );
    case "location_request":
      return typeof v.label === "string" && isOptionalBoolean(v.required);
    case "form": {
      if (typeof v.label !== "string" || !isOptionalBoolean(v.required)) return false;
      if (v.cta !== undefined && typeof v.cta !== "string") return false;
      if (v.flowId !== undefined && (typeof v.flowId !== "string" || v.flowId === "")) return false;
      if (v.fields === undefined) return v.flowId !== undefined; // a form needs fields, a flowId, or both
      if (!Array.isArray(v.fields) || v.fields.length === 0 || v.fields.length > MAX_FORM_FIELDS) return false;
      const keys = new Set<string>();
      return v.fields.every((field) => {
        const f = field as Record<string, unknown> | null;
        if (typeof f !== "object" || f === null) return false;
        const key = f.key;
        if (typeof key !== "string" || !FORM_KEY_PATTERN.test(key) || keys.has(key)) return false;
        keys.add(key);
        // Only the two plain question kinds fit in a form; each must itself be a valid block.
        return (f.kind === "text_input" || f.kind === "options") && isUiBlock(f);
      });
    }
    case "link_button":
      return (
        typeof v.label === "string" &&
        typeof v.url === "string" &&
        v.url.length > 0 &&
        (v.display === undefined || v.display === "button" || v.display === "text")
      );
    case "media":
      return (
        (v.type === "image" || v.type === "video") &&
        isHttpsMediaUrl(v.url) &&
        (v.caption === undefined || (typeof v.caption === "string" && v.caption.length <= MAX_MEDIA_CAPTION_LENGTH)) &&
        (v.poster === undefined || isHttpsMediaUrl(v.poster)) &&
        (v.fallback === undefined || (typeof v.fallback === "string" && v.fallback.length <= MAX_MEDIA_FALLBACK_LENGTH))
      );
    case "download_artifact":
      return (
        typeof v.filename === "string" &&
        typeof v.mimeType === "string" &&
        typeof v.size === "number" &&
        typeof v.url === "string" &&
        v.url.length > 0
      );
    case "request_original_attachment":
      return typeof v.attachmentId === "string" && v.attachmentId.length > 0;
    default:
      return false;
  }
}
