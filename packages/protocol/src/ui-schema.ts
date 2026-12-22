/**
 * Deliberately generic, not enumerated to the field level. "Ask for a pincode" or "ask for
 * gender" are instances of TextInputBlock/OptionsBlock, never first-class schema entries —
 * adding a new kind of question an agent might ask should never require a protocol change.
 */

export interface TextInputBlock {
  kind: "text_input";
  label: string;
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
  /**
   * Constraint hints, all optional, all forwarded to the native input's own matching attribute
   * (`min`/`max`/`step`/`maxlength`/`minlength`/`pattern`) and enforced client-side via the
   * browser's built-in HTML5 constraint validation (`reportValidity()`) before a value is ever
   * submitted — zero-dependency, no validation library needed. Same "hint, not a guarantee" as
   * `inputType` itself: a backend that actually depends on a value being in range must still
   * validate it again server-side, the same way it must for any other user input.
   */
  /** Numeric for `"number"`/`"range"`; an ISO date/month/week/time string (`"YYYY-MM-DD"` /
   *  `"YYYY-MM"` / `"YYYY-Www"` / `"HH:MM"`) for `"date"`/`"month"`/`"week"`/`"time"`. Ignored
   *  by every other `inputType`. */
  min?: number | string;
  max?: number | string;
  /** `"number"`/`"range"` only. */
  step?: number;
  /** Text-like `inputType`s only (`"text"`/`"multiline"`/`"email"`/`"tel"`/`"url"`). */
  maxLength?: number;
  minLength?: number;
  /** JS-regex source, no delimiters/flags (e.g. `"^[0-9]{6}$"`) — matched via the native
   *  `pattern` attribute. Text-like `inputType`s only. */
  pattern?: string;
}

export interface OptionsBlock {
  kind: "options";
  label: string;
  options: Array<{
    label: string;
    value: string;
    /** Optional muted second line rendered under the label (e.g. a one-sentence explanation of
     *  the choice). Additive: a widget that predates this field simply doesn't show it. */
    description?: string;
  }>;
  multiple?: boolean;
}

/** Coarse categories cover the common case; an explicit list covers precision — same
 *  "generic + escape hatch" shape as the rest of this schema. */
export type AttachmentAccept = "image" | "pdf" | "text" | "any" | string[];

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
  accept: AttachmentAccept;
  multiple?: boolean;
  /** Caps how many files a `multiple` selection accepts — enforced client-side the same way
   *  `AttachmentsFeatureConfig.maxSizeMB` already is (`packages/types/src/widget-config.ts`).
   *  Ignored when `multiple` is falsy (already capped at 1). */
  maxFiles?: number;
  /** Per-file size cap in MB, enforced client-side before the file is accepted into the
   *  selection — same unit/semantics as the widget-wide `AttachmentsFeatureConfig.maxSizeMB`
   *  default, but settable per-request since a photo and a warranty PDF don't need the same
   *  ceiling. */
  maxSizeMB?: number;
  /** When present, the widget merges the picked images (up to `combine.maxFiles`) into one
   *  image and uploads that single file. Non-image files are refused client-side. Additive:
   *  an older widget ignores it and uploads the files individually. */
  combine?: ImageCombineOptions;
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
  | DownloadArtifactBlock
  | RequestOriginalAttachmentBlock
  | LinkButtonBlock;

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
  "download_artifact",
  "request_original_attachment",
  "link_button",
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
  switch (kind) {
    case "text_input":
      return typeof v.label === "string";
    case "options":
      return (
        typeof v.label === "string" &&
        Array.isArray(v.options) &&
        v.options.every(
          (option) =>
            typeof option === "object" &&
            option !== null &&
            typeof (option as Record<string, unknown>).label === "string" &&
            typeof (option as Record<string, unknown>).value === "string" &&
            // `description` is optional, but when present it must be a string.
            ((option as Record<string, unknown>).description === undefined ||
              typeof (option as Record<string, unknown>).description === "string"),
        )
      );
    case "attachment_request":
      return (
        typeof v.label === "string" &&
        (typeof v.accept === "string" || Array.isArray(v.accept)) &&
        // `combine` is optional; when present it must at least carry a positive numeric maxFiles.
        (v.combine === undefined ||
          (typeof v.combine === "object" &&
            v.combine !== null &&
            typeof (v.combine as Record<string, unknown>).maxFiles === "number" &&
            ((v.combine as Record<string, unknown>).maxFiles as number) > 0))
      );
    case "link_button":
      return typeof v.label === "string" && typeof v.url === "string" && v.url.length > 0;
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
