import { Fragment, h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type {
  AttachmentRequestBlock,
  DownloadArtifactBlock,
  LinkButtonBlock,
  OptionsBlock,
  TextInputBlock,
} from "@sentix-ai/protocol";
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import type { WidgetState, TranscriptItem } from "../state.js";
import { optimizeAttachment, type OptimizedAttachment } from "../attachment-optimize.js";
import { combineImages, describeCombineFailure } from "../combine-images.js";
import { safeLinkUrl } from "../link-url.js";
import { ChatBubbleIcon, CheckIcon, CloseIcon, DownloadIcon } from "./icons.js";
import { FormattedText } from "./FormattedText.js";

interface MessageItemProps {
  item: TranscriptItem;
  agentIdentity: WidgetState["agentIdentity"];
  primaryColor: string;
  /** @param files - Present only when answering an `attachment_request` block — the real,
   *   already client-optimized files the user picked. */
  onAnswerBlock: (itemId: string, value: unknown, displayText: string, files?: OptimizedAttachment[]) => void;
  /** `features.attachments`, forwarded from `Window.tsx`/`MessageList.tsx` — see
   *  `attachment-optimize.ts`'s `optimizeAttachment`. Only reaches `AttachmentCard` (the
   *  `attachment_request` block renderer); other block kinds ignore it. */
  attachments?: AttachmentsFeatureConfig;
  /** Called by the "try again" button of a retryable error bubble. */
  onRetry?: (itemId: string) => void;
  /** `i18n.strings`, for the few texts this file owns (retry label, link and combine messages). */
  strings?: Record<string, string>;
}

/**
 * Renders exactly one `TranscriptItem`. Kept as a single switch-on-`kind` component rather than
 * one file per kind — the wireframes (`design/phase1-wireframes/Main.dc.html`) show every kind
 * sharing the same "agent avatar + bubble" outer shell, so splitting further would mostly
 * duplicate that shell across files rather than remove real duplication.
 */
export function MessageItem({ item, agentIdentity, primaryColor, onAnswerBlock, attachments, onRetry, strings }: MessageItemProps) {
  switch (item.kind) {
    case "system_notice":
      return (
        <div class="cb-system-notice">
          <span class="cb-divider" />
          <span class="cb-system-notice-text">{item.text}</span>
          <span class="cb-divider" />
        </div>
      );

    case "user_text":
      return (
        <div class="cb-row cb-row-end">
          <div class="cb-bubble cb-bubble-user" style={{ background: primaryColor }}>
            <FormattedText text={item.content} />
          </div>
        </div>
      );

    case "agent_text":
      return (
        <div class="cb-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="cb-bubble cb-bubble-agent">
            <FormattedText text={item.content} />
          </div>
        </div>
      );

    case "status":
      return (
        <div class="cb-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="cb-status-row">
            <span class="cb-status-label">{item.label}</span>
            <span class="cb-status-dots">
              <span />
              <span />
              <span />
            </span>
          </div>
        </div>
      );

    case "ui_block":
      return (
        <div class="cb-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <UiBlockCard item={item} primaryColor={primaryColor} onAnswerBlock={onAnswerBlock} attachments={attachments} strings={strings} />
        </div>
      );

    case "error":
      // An error looks like an agent bubble; a retryable one adds a "try again" button. The
      // widget clears `retryable` as soon as any newer turn starts, so the button only ever
      // appears on the latest error.
      return (
        <div class="cb-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="cb-bubble cb-bubble-agent cb-bubble-error" role="alert">
            <FormattedText text={item.message} />
            {item.retryable && onRetry && (
              <button type="button" class="cb-retry" style={{ color: primaryColor, borderColor: primaryColor }} onClick={() => onRetry(item.id)}>
                {strings?.retryLabel ?? "Try again"}
              </button>
            )}
          </div>
        </div>
      );

    default:
      // Exhaustiveness is intentionally not enforced here (TranscriptItem may grow widget-only
      // kinds later) — an unrecognized kind renders nothing rather than throwing.
      return null;
  }
}

function AgentAvatar({ agentIdentity, primaryColor }: { agentIdentity: WidgetState["agentIdentity"]; primaryColor: string }) {
  return (
    <div class="cb-avatar" style={{ background: `color-mix(in oklch, ${primaryColor} 14%, white)` }}>
      {agentIdentity.avatar ? (
        <img src={agentIdentity.avatar} alt="" width={18} height={18} style={{ borderRadius: "50%" }} />
      ) : (
        <ChatBubbleIcon size={13} color={primaryColor} />
      )}
    </div>
  );
}

function UiBlockCard({
  item,
  primaryColor,
  onAnswerBlock,
  attachments,
  strings,
}: {
  item: Extract<TranscriptItem, { kind: "ui_block" }>;
  primaryColor: string;
  onAnswerBlock: MessageItemProps["onAnswerBlock"];
  attachments?: AttachmentsFeatureConfig;
  strings?: Record<string, string>;
}) {
  const { block, answer, locked } = item;

  // `UiBlock` = `KnownUiBlock | UnknownUiBlock`, and `UnknownUiBlock.kind` is a bare `string` —
  // it overlaps every known literal, so switching on `block.kind` alone can't narrow `block`
  // itself the way a normal discriminated union would (TypeScript has to keep `UnknownUiBlock`
  // in the union in every case, since a `string`-typed `kind` is compatible with any literal).
  // The `as <Concrete>` casts below are safe: `block.kind` has already been checked against the
  // exact literal each interface declares, this only recovers the narrowing TS can't infer.
  switch (block.kind) {
    case "text_input": {
      const b = block as TextInputBlock;
      return (
        <TextInputCard
          label={b.label}
          placeholder={b.placeholder}
          inputType={b.inputType}
          min={b.min}
          max={b.max}
          step={b.step}
          maxLength={b.maxLength}
          minLength={b.minLength}
          pattern={b.pattern}
          answer={answer as string | number | undefined}
          locked={locked}
          onSubmit={(value, displayText) => onAnswerBlock(item.id, value, displayText)}
        />
      );
    }

    case "options": {
      const b = block as OptionsBlock;
      return (
        <OptionsCard
          label={b.label}
          options={b.options}
          multiple={b.multiple}
          answer={answer as string | string[] | undefined}
          locked={locked}
          primaryColor={primaryColor}
          onSubmit={(value, displayText) => onAnswerBlock(item.id, value, displayText)}
        />
      );
    }

    case "attachment_request": {
      const b = block as AttachmentRequestBlock;
      return (
        <AttachmentCard
          label={b.label}
          accept={b.accept}
          multiple={b.multiple}
          maxFiles={b.maxFiles}
          maxSizeMB={b.maxSizeMB}
          combine={b.combine}
          strings={strings}
          answer={answer as string[] | undefined}
          locked={locked}
          primaryColor={primaryColor}
          attachments={attachments}
          onSubmit={(files) => {
            const fileNames = files.map((f) => f.file.name);
            onAnswerBlock(item.id, fileNames, fileNames.join(", "), files);
          }}
        />
      );
    }

    case "download_artifact": {
      const b = block as DownloadArtifactBlock;
      return (
        // `download` (not just `target="_blank"`) is load-bearing: without it, some URL schemes
        // — data: URIs in particular — get refused as a top-level navigation by the browser
        // ("not allowed to navigate top frame to data URL") instead of downloading, which is
        // exactly what "download not working" looked like. `download` tells the browser this is
        // a save, not a navigation, for every URL scheme that supports it; `target`/`rel` stay
        // as a fallback for the rare case (e.g. a cross-origin URL without the right headers)
        // where a browser ignores `download` and falls back to navigating.
        <a class="cb-card cb-download-card" href={b.url} download={b.filename} target="_blank" rel="noopener noreferrer" title={`Download ${b.filename}`}>
          <DownloadIcon />
          <div class="cb-download-info">
            <div class="cb-card-label">{b.filename}</div>
            <div class="cb-card-hint">{formatBytes(b.size)}</div>
          </div>
        </a>
      );
    }

    case "link_button": {
      const b = block as LinkButtonBlock;
      // The URL comes from a flow or tool, so it is checked here, not trusted. A refused URL is
      // shown as plain text, never as a link.
      const href = safeLinkUrl(b.url);
      if (!href) {
        return (
          <div class="cb-card">
            <div class="cb-card-hint">{strings?.linkButtonBlocked ?? "This link can't be opened."}</div>
          </div>
        );
      }
      const newTab = b.newTab !== false;
      return (
        <a
          class="cb-link-button"
          href={href}
          target={newTab ? "_blank" : "_self"}
          rel="noopener noreferrer"
          style={{ background: primaryColor }}
        >
          {b.label}
        </a>
      );
    }

    default:
      // UnknownUiBlock — a future protocol `kind` this build doesn't recognize. Graceful
      // fallback per the design doc → "## Protocol versioning & compatibility": render
      // something safe rather than crash the whole message list.
      return (
        <div class="cb-card">
          <div class="cb-card-hint">This message contains content this version can't display.</div>
        </div>
      );
  }
}

/** `inputType` values that map onto the *same-named* native `<input type>` — every entry here
 *  is a value where `htmlType === inputType`, kept as a Set only so the mapping logic doesn't
 *  have to spell out each one as its own ternary branch. `"multiline"` (→ textarea), `"mobile"`
 *  (→ `type="tel"` with baked-in defaults) and `"tel"` (→ a split code+number UI) are handled
 *  separately below; the `"text"`/undefined default falls through to `"text"`. */
const NATIVE_INPUT_TYPES = new Set(["number", "date", "month", "week", "time", "range", "email", "url"]);

/** Loose but real email shape check: local-part "@" domain-with-at-least-one-dot. Native
 *  `type="email"` constraint validation alone accepts things like "ss@ss" — it only requires an
 *  "@", not an actual domain — which is why an explicit default pattern is worth having here
 *  even though `pattern` is already an author-overridable field. */
const DEFAULT_EMAIL_PATTERN = "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$";
/** 10 digits, first digit 6–9 — the standard shape for an Indian mobile number. */
const DEFAULT_MOBILE_PATTERN = "^[6-9][0-9]{9}$";
/** No strict shape requirement (country/STD codes vary in length worldwide) — just digits,
 *  spaces and a leading "+", 6–12 digits' worth. Only used when the block doesn't supply its own
 *  `pattern` for a `"tel"` field's number half. */
const DEFAULT_TEL_NUMBER_PATTERN = "^[0-9 -]{6,15}$";
/** Recognizes a URL that already states its scheme ("https://", "mailto:", ...) — anything else
 *  gets "https://" prepended before validation/submission, see the url-normalization comment
 *  below for why. */
const HAS_URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//;

function TextInputCard({
  label,
  placeholder,
  inputType,
  min,
  max,
  step,
  maxLength,
  minLength,
  pattern,
  answer,
  locked,
  onSubmit,
}: {
  label: string;
  placeholder?: string;
  inputType?: TextInputBlock["inputType"];
  min?: TextInputBlock["min"];
  max?: TextInputBlock["max"];
  step?: number;
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  /** `number` only for a previously-submitted `"number"`/`"range"` answer (see the submit
   *  handler's type coercion below) — every other `inputType` answers as a plain string. */
  answer?: string | number;
  locked: boolean;
  /** @param value - Correctly-typed for `FormEvent`/`TranscriptItem.answer`: a real `number`
   *   for `"number"`/`"range"`, a string for everything else (including date/month/week/time,
   *   deliberately kept as their native ISO string rather than a `Date` — see the submit
   *   handler's comment on why).
   * @param displayText - Always a string — what actually becomes this turn's message content,
   *   independent of `value`'s type. */
  onSubmit: (value: string | number, displayText: string) => void;
}) {
  const isRange = inputType === "range";
  const isMultiline = inputType === "multiline";
  const isTelSplit = inputType === "tel";
  const isMobile = inputType === "mobile";
  const isNumeric = inputType === "number" || isRange;

  const [value, setValue] = useState(
    answer !== undefined ? String(answer) : isRange ? String(min ?? 0) : "",
  );
  // The split tel UI has its own two-piece state instead of the single `value` above — combined
  // into one string only at submit time (and here at mount, split back apart from a previously
  // submitted `answer` — see the same "remount after close/reopen" scenario noted on OptionsCard).
  // Tel/mobile answers are always strings (never the numeric-coerced case above), so no `typeof`
  // guard is needed before calling `.split` on `answer` here.
  const [telCode, setTelCode] = useState(() => (isTelSplit && answer ? String(answer).split(" ")[0] : "+91"));
  const [telNumber, setTelNumber] = useState(() => (isTelSplit && answer ? String(answer).split(" ").slice(1).join(" ") : ""));

  const htmlInputType = isMobile ? "tel" : inputType && NATIVE_INPUT_TYPES.has(inputType) ? inputType : "text";
  const effectivePattern = pattern ?? (inputType === "email" ? DEFAULT_EMAIL_PATTERN : isMobile ? DEFAULT_MOBILE_PATTERN : isTelSplit ? DEFAULT_TEL_NUMBER_PATTERN : undefined);
  const effectiveMaxLength = maxLength ?? (isMobile ? 10 : undefined);
  const effectiveMinLength = minLength ?? (isMobile ? 10 : undefined);

  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (e: Event) => {
    e.preventDefault();
    let finalValue = isTelSplit ? `${telCode.trim()} ${telNumber.trim()}`.trim() : value.trim();

    // URLs: a normal user types "abc.com", not "https://abc.com" — native type="url" validation
    // rejects the former (it requires an explicit scheme) even though it's exactly what most
    // people mean. Fix the value before validating instead of just rejecting what they typed.
    if (inputType === "url" && finalValue && !HAS_URL_SCHEME.test(finalValue)) {
      finalValue = `https://${finalValue}`;
      setValue(finalValue);
      if (inputRef.current) inputRef.current.value = finalValue; // sync the DOM before reportValidity reads it
    }

    // Native HTML5 constraint validation (type/min/max/step/maxlength/minlength/pattern, all set
    // as real attributes below) — reportValidity() both checks and, if invalid, pops the
    // browser's own inline validation bubble on the offending field(s). Zero-dependency: no
    // validation library needed for what the platform already does natively.
    if (!formRef.current?.reportValidity()) return;
    if (!finalValue) return;

    // Number/range answers submit as a real `number` — FormEvent.value and TranscriptItem.answer
    // otherwise carried the raw <input> DOM string forever, which is technically correct (every
    // DOM input value is a string) but not what a listener doing arithmetic on "how many units"
    // wants to receive. Date/month/week/time deliberately stay as their native ISO strings
    // instead of becoming a JS `Date` here: `new Date("2026-08-29")` parses as UTC midnight,
    // which renders as the *previous* day in every negative-UTC-offset timezone — a well-known
    // footgun a listener converting the ISO string themselves, in their own locale-aware way,
    // avoids entirely. `displayText` (the turn's actual message content) is always the string
    // form regardless, so the two intentionally diverge here.
    const typedValue: string | number = isNumeric ? Number(finalValue) : finalValue;
    onSubmit(typedValue, finalValue);
  };

  return (
    <div class="cb-card">
      <div class="cb-card-label">{label}</div>
      {locked ? (
        <div class="cb-card-answer">
          <span>{answer}</span>
          <CheckIcon color="oklch(65% 0.15 150)" />
        </div>
      ) : (
        <form ref={formRef} class={`cb-card-form${isMultiline ? " cb-card-form-multiline" : ""}`} onSubmit={submit}>
          {isMultiline ? (
            <textarea
              class="cb-card-input cb-card-textarea"
              value={value}
              placeholder={placeholder}
              rows={3}
              maxLength={effectiveMaxLength}
              minLength={effectiveMinLength}
              onInput={(e) => setValue((e.target as HTMLTextAreaElement).value)}
            />
          ) : isRange ? (
            <div class="cb-card-range">
              <input
                type="range"
                class="cb-card-range-input"
                value={value}
                min={min ?? 0}
                max={max ?? 100}
                step={step ?? 1}
                onInput={(e) => setValue((e.target as HTMLInputElement).value)}
              />
              <span class="cb-card-range-value">{value}</span>
            </div>
          ) : isTelSplit ? (
            // Split horizontally — STD/country code, then the number — because that's how a
            // phone number is actually entered, not as one undifferentiated digit string.
            <div class="cb-card-tel">
              <input
                class="cb-card-input cb-card-tel-code"
                type="tel"
                value={telCode}
                placeholder="+91"
                maxLength={4}
                pattern="^\+?[0-9]{1,4}$"
                title="Country/STD code"
                onInput={(e) => setTelCode((e.target as HTMLInputElement).value)}
              />
              <input
                class="cb-card-input cb-card-tel-number"
                type="tel"
                value={telNumber}
                placeholder={placeholder ?? "Phone number"}
                pattern={effectivePattern}
                maxLength={maxLength}
                minLength={minLength}
                title="Phone number"
                onInput={(e) => setTelNumber((e.target as HTMLInputElement).value)}
              />
            </div>
          ) : (
            <input
              ref={inputRef}
              class="cb-card-input"
              type={htmlInputType}
              inputMode={isMobile ? "numeric" : undefined}
              value={value}
              placeholder={placeholder}
              min={min}
              max={max}
              step={step}
              maxLength={effectiveMaxLength}
              minLength={effectiveMinLength}
              pattern={effectivePattern}
              onInput={(e) => setValue((e.target as HTMLInputElement).value)}
            />
          )}
          <button type="submit" class="cb-card-submit" title="Submit">
            <CheckIcon />
          </button>
        </form>
      )}
      {locked && <div class="cb-card-footnote">Submitted · locked</div>}
    </div>
  );
}

function OptionsCard({
  label,
  options,
  multiple,
  answer,
  locked,
  primaryColor,
  onSubmit,
}: {
  label: string;
  options: OptionsBlock["options"];
  multiple?: boolean;
  answer?: string | string[];
  locked: boolean;
  primaryColor: string;
  onSubmit: (value: string | string[], displayText: string) => void;
}) {
  // Local, in-progress selection for the multi-select case (nothing to submit yet, so there's
  // no `answer` prop to reflect). Single-select never touches this — it submits immediately.
  const [pendingSelection, setPendingSelection] = useState<string[]>([]);

  // The *displayed* selection always prefers the authoritative `answer` prop once one exists,
  // falling back to the local in-progress selection only while nothing has been submitted yet.
  // Deliberately NOT seeded from `answer` via useState's initial value — that only runs once at
  // mount, so if this component was already mounted (unlocked) when the answer arrived, local
  // state would never pick it up and the just-picked option would render as unselected until
  // something else (e.g. closing and reopening the window, which remounts this component)
  // forced a fresh read of `answer`. Reading `answer` directly on every render fixes that.
  const effectiveSelection = answer !== undefined ? (Array.isArray(answer) ? answer : [answer]) : pendingSelection;
  const isSelected = (value: string) => effectiveSelection.includes(value);

  const choose = (value: string) => {
    if (locked) return;
    if (!multiple) {
      const chosen = options.find((o) => o.value === value);
      onSubmit(value, chosen?.label ?? value);
      return;
    }
    setPendingSelection((prev) => (prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value]));
  };

  return (
    <div class="cb-card cb-card-options">
      <div class="cb-card-label">
        {label}
        {multiple ? " · choose one or more" : ""}
      </div>
      <div class="cb-options-list">
        {options.map((option) => {
          const active = isSelected(option.value);
          return (
            <button
              type="button"
              key={option.value}
              class={`cb-option${active ? " cb-option-active" : ""}${locked && !active ? " cb-option-dimmed" : ""}`}
              style={active ? { borderColor: primaryColor, color: primaryColor, background: `color-mix(in oklch, ${primaryColor} 12%, white)` } : undefined}
              disabled={locked}
              title={active ? `Selected: ${option.label}` : option.label}
              aria-pressed={active}
              onClick={() => choose(option.value)}
            >
              {/* Multi-select gets a checkbox-shaped indicator, single-select a radio-shaped
                  one — the option list looks distinguishably "pick many" vs "pick one" even
                  before the user touches anything. */}
              <span class={`cb-option-mark${multiple ? " cb-option-mark-box" : " cb-option-mark-radio"}${active ? " cb-option-mark-active" : ""}`} style={active ? { borderColor: primaryColor, background: multiple ? primaryColor : "transparent" } : undefined}>
                {active && (multiple ? <CheckIcon size={11} color="white" /> : <span class="cb-option-mark-dot" style={{ background: primaryColor }} />)}
              </span>
              <span class="cb-option-label">
                {option.label}
                {/* Optional muted second line (e.g. a one-sentence explanation of the choice). */}
                {option.description && <span class="cb-option-description">{option.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {multiple && !locked && pendingSelection.length > 0 && (
        <button
          type="button"
          class="cb-card-submit-wide"
          title="Confirm selection"
          style={{ background: primaryColor }}
          onClick={() =>
            onSubmit(
              pendingSelection,
              options
                .filter((o) => pendingSelection.includes(o.value))
                .map((o) => o.label)
                .join(", "),
            )
          }
        >
          Confirm ({pendingSelection.length})
        </button>
      )}
    </div>
  );
}

/** One selected file's preview state — `previewUrl` is only set for images (a real thumbnail);
 *  everything else gets a generic file badge instead of attempting a render, per
 *  the design doc → "## Attachments": PDF *page* rendering specifically needs a real
 *  PDF-rendering library and is explicitly deferred to a lazy-loaded Phase 4/5 module, never
 *  bundled into the core widget — a filename + extension badge is the "light, no performance
 *  hit" version of a PDF preview this phase can actually afford. */
interface AttachmentPreview {
  file: File;
  original?: OptimizedAttachment["original"];
  previewUrl?: string;
  isImage: boolean;
}

function AttachmentCard({
  label,
  accept,
  multiple,
  maxFiles,
  maxSizeMB,
  combine,
  strings,
  answer,
  locked,
  primaryColor,
  attachments,
  onSubmit,
}: {
  label: string;
  accept: AttachmentRequestBlock["accept"];
  multiple?: boolean;
  maxFiles?: number;
  maxSizeMB?: number;
  /** When set, the picked pictures are merged into ONE image before sending. */
  combine?: AttachmentRequestBlock["combine"];
  strings?: Record<string, string>;
  answer?: string[];
  locked: boolean;
  primaryColor: string;
  attachments?: AttachmentsFeatureConfig;
  onSubmit: (files: OptimizedAttachment[]) => void;
}) {
  const [previews, setPreviews] = useState<AttachmentPreview[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  /** True while the merge runs (decoding and encoding can take a moment on a phone). */
  const [combining, setCombining] = useState(false);
  const acceptAttr = Array.isArray(accept) ? accept.join(",") : accept === "image" ? "image/*" : accept === "pdf" ? "application/pdf" : accept === "text" ? "text/*" : undefined;
  // A combine request is capped by `combine.maxFiles`, whatever `maxFiles` says.
  const effectiveMaxFiles = combine ? combine.maxFiles : multiple ? maxFiles : 1;
  const remainingSlots = effectiveMaxFiles !== undefined ? Math.max(0, effectiveMaxFiles - previews.length) : undefined;
  // Reserve a fresh key each render pass so re-rendering the file <input> (needed to let the
  // same filename be picked again after being removed — see the input's key prop below) doesn't
  // fight with Preact's own reconciliation of it.
  const filePickerKey = useRef(0);

  // Object URLs must be revoked exactly once, when a file actually leaves the selection — never
  // on every `previews` change, since selections now accumulate (see handleFiles) and most
  // `previews` changes keep most of the existing entries around. Revocation happens explicitly
  // in `removeFile` for a user-initiated removal, and here, via a ref (so the cleanup always
  // sees the latest list, not a stale one captured by an empty-dependency effect), for the case
  // where the whole card unmounts with files still selected.
  const previewsRef = useRef<AttachmentPreview[]>(previews);
  useEffect(() => {
    previewsRef.current = previews;
  }, [previews]);
  useEffect(() => {
    return () => {
      for (const p of previewsRef.current) if (p.previewUrl) URL.revokeObjectURL(p.previewUrl);
    };
  }, []);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setError(undefined);
    let files = Array.from(fileList);
    if (combine) {
      // Only pictures can be merged. Refuse the whole pick here, so the user sees why right away
      // rather than after pressing Send.
      if (files.some((f) => !f.type.startsWith("image/") || f.type === "image/svg+xml")) {
        setError(describeCombineFailure("non_image", strings, maxSizeMB));
        filePickerKey.current += 1;
        return;
      }
    }
    const availableSlots = effectiveMaxFiles !== undefined ? effectiveMaxFiles - previews.length : undefined;
    if (availableSlots !== undefined && files.length > availableSlots) {
      setError(
        availableSlots <= 0
          ? `You can attach at most ${effectiveMaxFiles} file${effectiveMaxFiles === 1 ? "" : "s"} here.`
          : `Only ${availableSlots} more file${availableSlots === 1 ? "" : "s"} can be added here.`,
      );
      files = files.slice(0, Math.max(0, availableSlots));
    }
    if (maxSizeMB) {
      // Checked against the file the user actually picked, before optimization — the limit is a
      // UX guardrail on what they selected, not on the (typically smaller) re-encoded result.
      const tooBig = files.filter((f) => f.size > maxSizeMB * 1024 * 1024);
      if (tooBig.length > 0) {
        setError((prev) => (prev ? `${prev} Each file must be under ${maxSizeMB} MB.` : `Each file must be under ${maxSizeMB} MB.`));
        files = files.filter((f) => f.size <= maxSizeMB * 1024 * 1024);
      }
    }
    // Re-encode images to AVIF/WebP and structurally recompress PDFs before building previews —
    // see the design doc → "## Attachments" → "### Frontend optimization". A no-op for
    // file types neither built-in handles, and falls back to the original file untouched on any
    // failure (including a configured attachmentCompressor declining, throwing, or timing out).
    // A combine request skips this: the merge re-encodes everything once, in the format the flow
    // asked for, so optimizing each picture first would only cost time (and could pick AVIF).
    const optimized: OptimizedAttachment[] = combine
      ? files.map((file) => ({ file }))
      : await Promise.all(files.map((f) => optimizeAttachment(f, attachments)));
    const newPreviews = optimized.map(({ file, original }) => {
      const isImage = file.type.startsWith("image/");
      return { file, original, isImage, previewUrl: isImage ? URL.createObjectURL(file) : undefined };
    });
    // Appended, not replaced — a mobile user picking one photo per tap (the realistic way to
    // "multi-select" on a phone, where holding ctrl/cmd to multi-select in the OS picker isn't
    // an option) needs each tap to add to the running selection, not overwrite it.
    setPreviews((prev) => [...prev, ...newPreviews]);
    filePickerKey.current += 1;
  };

  /** Sends the selection. For a combine request, merges the pictures into one first; a failed
   *  merge shows its reason on the card and sends nothing. */
  const submit = async () => {
    if (!combine) {
      onSubmit(previews.map((p): OptimizedAttachment => ({ file: p.file, original: p.original })));
      return;
    }
    setCombining(true);
    setError(undefined);
    const limitMB = maxSizeMB ?? attachments?.maxSizeMB;
    const result = await combineImages(
      previews.map((p) => p.file),
      combine,
      limitMB ? limitMB * 1024 * 1024 : undefined,
    );
    setCombining(false);
    if (!result.ok) {
      setError(describeCombineFailure(result.reason, strings, limitMB));
      return;
    }
    onSubmit([{ file: result.file }]);
  };

  const removeFile = (target: AttachmentPreview) => {
    if (target.previewUrl) URL.revokeObjectURL(target.previewUrl);
    setPreviews((prev) => prev.filter((p) => p !== target));
    setError(undefined);
  };

  // Once a single-file slot is filled, hide the picker entirely rather than leaving it sitting
  // next to the selected file — re-clicking "Choose file" in single mode used to silently
  // replace the existing selection, which read as broken. Removing the file first (below) is
  // now the only way back to the picker, so there's exactly one obvious action at a time.
  const showPicker = remainingSlots === undefined || remainingSlots > 0;

  return (
    <div class="cb-card">
      <div class="cb-card-label">{label}</div>
      {locked ? (
        previews.length > 0 ? (
          // Same component instance survived the lock transition (see the OptionsCard fix's
          // comment on why that matters) — real thumbnails are still available.
          <div class="cb-attachment-thumbs">
            {previews.map((p) => (
              <AttachmentThumb key={p.file.name} preview={p} />
            ))}
          </div>
        ) : (
          <div class="cb-card-answer">
            <span>{(answer ?? []).join(", ")}</span>
            <CheckIcon color="oklch(65% 0.15 150)" />
          </div>
        )
      ) : (
        <div class="cb-attachment-picker">
          {previews.length > 0 && (
            <div class="cb-attachment-thumbs">
              {previews.map((p) => (
                <AttachmentThumb key={p.file.name} preview={p} onRemove={() => removeFile(p)} />
              ))}
            </div>
          )}
          {showPicker ? (
            <label class="cb-attachment-choose" title="Choose file(s)">
              <input
                key={filePickerKey.current}
                type="file"
                class="cb-attachment-input"
                accept={acceptAttr}
                multiple={multiple}
                onChange={(e) => handleFiles((e.target as HTMLInputElement).files)}
              />
              Choose file{multiple ? "s" : ""}
            </label>
          ) : (
            <div class="cb-card-hint">Maximum reached — remove a file to choose another.</div>
          )}
          <div class="cb-card-hint">
            Accepts {Array.isArray(accept) ? accept.join(", ") : accept}
            {multiple ? " · multiple files" : ""}
            {effectiveMaxFiles ? ` · up to ${effectiveMaxFiles}` : ""}
            {maxSizeMB ? ` · max ${maxSizeMB} MB each` : ""}
          </div>
          {error && <div class="cb-attachment-error">{error}</div>}
          {previews.length > 0 && (
            <button
              type="button"
              class="cb-card-submit-wide"
              title="Send file(s)"
              style={{ background: primaryColor }}
              disabled={combining}
              onClick={() => void submit()}
            >
              {combining
                ? "Combining…"
                : combine && previews.length > 1
                  ? `Combine and send ${previews.length} pictures`
                  : `Send ${previews.length} file${previews.length > 1 ? "s" : ""}`}
            </button>
          )}
        </div>
      )}
      {locked && <div class="cb-card-footnote">Sent · locked</div>}
    </div>
  );
}

function AttachmentThumb({ preview, onRemove }: { preview: AttachmentPreview; onRemove?: () => void }) {
  const extension = preview.file.name.split(".").pop()?.toUpperCase() ?? "FILE";
  return (
    <div class="cb-attachment-thumb" title={preview.file.name}>
      <div class="cb-attachment-thumb-image-wrap">
        {preview.previewUrl ? (
          <img src={preview.previewUrl} alt={preview.file.name} class="cb-attachment-thumb-img" />
        ) : (
          <div class="cb-attachment-thumb-badge">{extension}</div>
        )}
        {onRemove && (
          <button type="button" class="cb-attachment-thumb-remove" title="Remove file" aria-label="Remove file" onClick={onRemove}>
            <CloseIcon size={10} color="white" />
          </button>
        )}
      </div>
      <div class="cb-attachment-thumb-name">{preview.file.name}</div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
