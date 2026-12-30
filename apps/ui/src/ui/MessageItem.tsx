import { Fragment, h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  DEFAULT_TEL_NUMBER_PATTERN,
  TEL_CODE_PATTERN,
  acceptToMimePatterns,
  effectiveTextValidations,
  validateAnswer,
  type AttachmentRequestBlock,
  type DownloadArtifactBlock,
  type FormAnswer,
  type FormBlock,
  type LinkButtonBlock,
  type MediaBlock,
  type LocationAnswer,
  type LocationRequestBlock,
  type OptionsBlock,
  type TextInputBlock,
} from "@sentix-ai/protocol";
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import type { WidgetState, TranscriptItem } from "../state.js";
import { optimizeAttachment, type OptimizedAttachment } from "../attachment-optimize.js";
import { combineImages, describeCombineFailure } from "../combine-images.js";
import { safeLinkUrl } from "../link-url.js";
import { ChatBubbleIcon, CheckIcon, CloseIcon, DownloadIcon } from "./icons.js";
import { toImageSrc } from "./strings.js";
import { FormattedText, InlineText } from "./FormattedText.js";
import { CardHint } from "./CardHint.js";
import { SelectCard } from "./SelectInput.js";
import { LocationCard } from "./LocationCard.js";
import { FormCard } from "./FormCard.js";
import { MediaCard } from "./MediaCard.js";

interface MessageItemProps {
  item: TranscriptItem;
  agentIdentity: WidgetState["agentIdentity"];
  primaryColor: string;
  /** @param files - Present only when answering an `attachment_request` block — the real,
   *   already reviewed and client-optimized files the user picked. */
  onAnswerBlock: (itemId: string, value: unknown, displayText: string, files?: OptimizedAttachment[]) => void | Promise<void>;
  /** Called by an `attachment_request` card on Send, before anything is done to the files: lets
   *  the host's `FormEvent` listeners change them (see `SentixWidgetImpl.reviewFiles`). Resolves
   *  to the files to carry on with. When missing, the files go on unchanged. */
  onReviewFiles?: (itemId: string, files: File[]) => Promise<File[]>;
  /** A bot link was clicked; return `true` to stop the browser following it (`LinkEvent`). */
  onLinkClick?: (link: { url: string; label: string; newTab: boolean; display: "button" | "text" }) => boolean;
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
export function MessageItem({ item, agentIdentity, primaryColor, onAnswerBlock, onReviewFiles, onLinkClick, attachments, onRetry, strings }: MessageItemProps) {
  switch (item.kind) {
    case "system_notice":
      return (
        <div class="sentix-system-notice">
          <span class="sentix-divider" />
          <span class="sentix-system-notice-text">{item.text}</span>
          <span class="sentix-divider" />
        </div>
      );

    case "user_text":
      return (
        <div class="sentix-row sentix-row-end sentix-row-user">
          <div class="sentix-bubble sentix-bubble-user" style={{ background: primaryColor }}>
            <FormattedText text={item.content} />
          </div>
        </div>
      );

    case "agent_text":
      return (
        <div class="sentix-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="sentix-bubble sentix-bubble-agent">
            <FormattedText text={item.content} />
            {item.hint && <div class="sentix-bubble-hint"><InlineText text={item.hint} /></div>}
          </div>
        </div>
      );

    case "status":
      return (
        <div class="sentix-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="sentix-status-row">
            <span class="sentix-status-label">{item.label}</span>
            <span class="sentix-status-dots">
              <span />
              <span />
              <span />
            </span>
          </div>
        </div>
      );

    case "ui_block":
      return (
        <div class="sentix-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <UiBlockCard item={item} primaryColor={primaryColor} onAnswerBlock={onAnswerBlock} onReviewFiles={onReviewFiles} onLinkClick={onLinkClick} attachments={attachments} strings={strings} />
        </div>
      );

    case "error":
      // An error looks like an agent bubble; a retryable one adds a "try again" button. The
      // widget clears `retryable` as soon as any newer turn starts, so the button only ever
      // appears on the latest error.
      return (
        <div class="sentix-row">
          <AgentAvatar agentIdentity={agentIdentity} primaryColor={primaryColor} />
          <div class="sentix-bubble sentix-bubble-agent sentix-bubble-error" role="alert">
            <FormattedText text={item.message} />
            {item.retryable && onRetry && (
              <button type="button" class="sentix-retry" style={{ color: primaryColor, borderColor: primaryColor }} onClick={() => onRetry(item.id)}>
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

/** The bot's picture: `identity.avatar` (an address or inline SVG), else the built-in mark. */
export function AgentAvatar({ agentIdentity, primaryColor }: { agentIdentity: WidgetState["agentIdentity"]; primaryColor: string }) {
  const avatarSrc = toImageSrc(agentIdentity.avatar);
  return (
    <div class="sentix-avatar" style={{ background: `color-mix(in oklch, ${primaryColor} 14%, white)` }}>
      {avatarSrc ? (
        <img src={avatarSrc} alt="" width={18} height={18} style={{ borderRadius: "50%", objectFit: "cover" }} />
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
  onReviewFiles,
  onLinkClick,
  attachments,
  strings,
}: {
  item: Extract<TranscriptItem, { kind: "ui_block" }>;
  primaryColor: string;
  onAnswerBlock: MessageItemProps["onAnswerBlock"];
  onReviewFiles?: MessageItemProps["onReviewFiles"];
  onLinkClick?: MessageItemProps["onLinkClick"];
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
          block={b}
          answer={answer as string | number | undefined}
          locked={locked}
          onSubmit={(value, displayText) => onAnswerBlock(item.id, value, displayText)}
        />
      );
    }

    case "options": {
      const b = block as OptionsBlock;
      // `display: "select"` is a dropdown with its own Submit button (single or multiple, with an
      // optional search box); anything else is the list of buttons.
      if (b.display === "select") {
        return (
          <SelectCard
            block={b}
            answer={answer as string | string[] | undefined}
            locked={locked}
            primaryColor={primaryColor}
            strings={strings}
            onSubmit={(value, displayText) => onAnswerBlock(item.id, value, displayText)}
          />
        );
      }
      return (
        <OptionsCard
          block={b}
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
          block={b}
          strings={strings}
          answer={answer as string[] | undefined}
          locked={locked}
          primaryColor={primaryColor}
          attachments={attachments}
          onReview={onReviewFiles ? (files) => onReviewFiles(item.id, files) : undefined}
          onSubmit={(files) => {
            const fileNames = files.map((f) => f.file.name);
            onAnswerBlock(item.id, fileNames, fileNames.join(", "), files);
          }}
        />
      );
    }

    case "location_request": {
      const b = block as LocationRequestBlock;
      return (
        <LocationCard
          block={b}
          answer={answer as LocationAnswer | string | undefined}
          locked={locked}
          primaryColor={primaryColor}
          strings={strings}
          // A place, a typed address (a string), or nothing (the question was skipped).
          onSubmit={(value, displayText) => onAnswerBlock(item.id, value, displayText)}
        />
      );
    }

    case "form": {
      const b = block as FormBlock;
      return (
        <FormCard
          block={b}
          answer={answer as FormAnswer | undefined}
          locked={locked}
          primaryColor={primaryColor}
          strings={strings}
          // Every field's answer by key, or nothing (an optional form that was skipped).
          onSubmit={(value, displayText) => onAnswerBlock(item.id, value, displayText)}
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
        <a class="sentix-card sentix-download-card" href={b.url} download={b.filename} target="_blank" rel="noopener noreferrer" title={`Download ${b.filename}`}>
          <DownloadIcon />
          <div class="sentix-download-info">
            <div class="sentix-card-label">{b.filename}</div>
            <div class="sentix-card-hint">{formatBytes(b.size)}</div>
          </div>
        </a>
      );
    }

    case "media":
      return <MediaCard block={block as MediaBlock} strings={strings} />;

    case "link_button": {
      const b = block as LinkButtonBlock;
      // The URL comes from a flow or tool, so it is checked here, not trusted. A refused URL is
      // shown as plain text, never as a link.
      const href = safeLinkUrl(b.url);
      if (!href) {
        return (
          <div class="sentix-card">
            <div class="sentix-card-hint">{strings?.linkButtonBlocked ?? "This link can't be opened."}</div>
          </div>
        );
      }
      const newTab = b.newTab !== false;
      const display = b.display === "text" ? "text" : "button";
      // Lets a host listener take over the navigation (`LinkEvent`). Skipped when the visitor asked the
      // browser for something specific (modifier keys, a non-primary button), which the browser handles.
      const onClick = (event: MouseEvent): void => {
        if (!onLinkClick || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (onLinkClick({ url: href, label: b.label, newTab, display })) event.preventDefault();
      };
      // `display: "text"` is an ordinary text link in the conversation, not a filled button.
      if (display === "text") {
        return (
          <a class="sentix-link-text" href={href} target={newTab ? "_blank" : "_self"} rel="noopener noreferrer" style={{ color: primaryColor }} onClick={onClick}>
            {b.label}
          </a>
        );
      }
      return (
        <a
          class="sentix-link-button"
          href={href}
          target={newTab ? "_blank" : "_self"}
          rel="noopener noreferrer"
          style={{ background: primaryColor }}
          onClick={onClick}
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
        <div class="sentix-card">
          <div class="sentix-card-hint">This message contains content this version can't display.</div>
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

/** Recognizes a URL that already states its scheme ("https://", "mailto:", ...) — anything else
 *  gets "https://" prepended before validation/submission, see the url-normalization comment
 *  below for why. */
const HAS_URL_SCHEME = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//;

function TextInputCard({
  block,
  answer,
  locked,
  onSubmit,
}: {
  /** The block as sent. Its `inputType`, `placeholder`, `required`, `defaultValue` and
   *  `validations` drive the field, the native attributes and the disabled state of Submit. */
  block: TextInputBlock;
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
  const { inputType, label, placeholder } = block;
  const isRange = inputType === "range";
  const isMultiline = inputType === "multiline";
  const isTelSplit = inputType === "tel";
  const isMobile = inputType === "mobile";
  const isNumeric = inputType === "number" || isRange;

  // The block's own rules with the input type's built-in defaults filled in (an email pattern, a
  // 10-digit mobile number). These feed the native attributes below AND `validateAnswer`, so what
  // the browser enforces and what Submit's disabled state / the server check agree.
  const rules = effectiveTextValidations(inputType, block.validations);
  const { min, max, step, maxLength, minLength } = rules;
  const required = block.required !== false;

  // A previously submitted answer wins, then the block's own default, then a range's lowest value.
  const startText = answer !== undefined ? String(answer) : block.defaultValue !== undefined ? String(block.defaultValue) : undefined;
  const [value, setValue] = useState(startText ?? (isRange ? String(min ?? 0) : ""));
  // The split tel UI has its own two-piece state instead of the single `value` above — combined
  // into one string only at submit time (and here at mount, split back apart from a previously
  // submitted `answer` — see the same "remount after close/reopen" scenario noted on OptionsCard).
  // Tel/mobile answers are always strings (never the numeric-coerced case above), so no `typeof`
  // guard is needed before calling `.split` on the start text here.
  const [telCode, setTelCode] = useState(() => (isTelSplit && startText ? startText.split(" ")[0] : "+91"));
  const [telNumber, setTelNumber] = useState(() => (isTelSplit && startText ? startText.split(" ").slice(1).join(" ") : ""));

  const htmlInputType = isMobile ? "tel" : inputType && NATIVE_INPUT_TYPES.has(inputType) ? inputType : "text";

  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  /** What would be submitted right now, as text: the split phone number joined (an untouched
   *  number half counts as no answer, so an optional phone can be skipped), URLs given the
   *  "https://" a visitor leaves out. The same string is validated and submitted. */
  const currentText = (): string => {
    let text = isTelSplit ? (telNumber.trim() ? `${telCode.trim()} ${telNumber.trim()}` : "") : value.trim();
    // URLs: a normal user types "abc.com", not "https://abc.com" — native type="url" validation
    // rejects the former (it requires an explicit scheme) even though it's exactly what most
    // people mean. Fix the value before validating instead of just rejecting what they typed.
    if (inputType === "url" && text && !HAS_URL_SCHEME.test(text)) text = `https://${text}`;
    return text;
  };

  // Submit is disabled until the answer passes the same check a server runs (`validateAnswer`),
  // so the user sees what is wrong while typing instead of after pressing the button.
  const pendingText = currentText();
  const issue = validateAnswer(block, isNumeric && pendingText !== "" ? Number(pendingText) : pendingText);

  const submit = (e: Event) => {
    e.preventDefault();
    if (issue !== null) return;
    const finalValue = currentText();
    if (inputType === "url" && finalValue !== value.trim()) {
      setValue(finalValue);
      if (inputRef.current) inputRef.current.value = finalValue; // sync the DOM before reportValidity reads it
    }

    // Native HTML5 constraint validation (type/min/max/step/maxlength/minlength/pattern, all set
    // as real attributes below) — reportValidity() both checks and, if invalid, pops the
    // browser's own inline validation bubble on the offending field(s). Zero-dependency: no
    // validation library needed for what the platform already does natively.
    if (!formRef.current?.reportValidity()) return;
    // An empty answer only gets here for an optional question, which the user chose to skip.
    if (!finalValue) {
      onSubmit("", "");
      return;
    }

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
    <div class="sentix-card">
      <div class="sentix-card-label"><InlineText text={label} /></div>
      {!locked && <CardHint hint={block.hint} />}
      {locked ? (
        <div class="sentix-card-answer">
          <span>{answer}</span>
          <CheckIcon color="oklch(65% 0.15 150)" />
        </div>
      ) : (
        <form ref={formRef} class={`sentix-card-form${isMultiline ? " sentix-card-form-multiline" : ""}`} onSubmit={submit}>
          {isMultiline ? (
            <textarea
              class="sentix-card-input sentix-card-textarea"
              value={value}
              placeholder={placeholder}
              rows={3}
              required={required}
              maxLength={maxLength}
              minLength={minLength}
              onInput={(e) => setValue((e.target as HTMLTextAreaElement).value)}
            />
          ) : isRange ? (
            <div class="sentix-card-range">
              <input
                type="range"
                class="sentix-card-range-input"
                value={value}
                min={min ?? 0}
                max={max ?? 100}
                step={step ?? 1}
                onInput={(e) => setValue((e.target as HTMLInputElement).value)}
              />
              <span class="sentix-card-range-value">{value}</span>
            </div>
          ) : isTelSplit ? (
            // Split horizontally — STD/country code, then the number — because that's how a
            // phone number is actually entered, not as one undifferentiated digit string.
            <div class="sentix-card-tel">
              <input
                class="sentix-card-input sentix-card-tel-code"
                type="tel"
                value={telCode}
                placeholder="+91"
                maxLength={4}
                pattern={TEL_CODE_PATTERN}
                title="Country/STD code"
                onInput={(e) => setTelCode((e.target as HTMLInputElement).value)}
              />
              <input
                class="sentix-card-input sentix-card-tel-number"
                type="tel"
                value={telNumber}
                placeholder={placeholder ?? "Phone number"}
                required={required}
                pattern={rules.pattern ?? DEFAULT_TEL_NUMBER_PATTERN}
                maxLength={maxLength}
                minLength={minLength}
                title="Phone number"
                onInput={(e) => setTelNumber((e.target as HTMLInputElement).value)}
              />
            </div>
          ) : (
            <input
              ref={inputRef}
              class="sentix-card-input"
              // Preact 11 types `type` as a union that ties other props to each value; the value is already limited to native input types above, so one representative literal satisfies it.
              type={htmlInputType as "text"}
              inputMode={isMobile ? "numeric" : undefined}
              value={value}
              placeholder={placeholder}
              min={min}
              max={max}
              step={step}
              required={required}
              maxLength={maxLength}
              minLength={minLength}
              pattern={rules.pattern}
              onInput={(e) => setValue((e.target as HTMLInputElement).value)}
            />
          )}
          <button type="submit" class="sentix-card-submit" title={issue ? issue.message : "Submit"} disabled={issue !== null}>
            <CheckIcon />
          </button>
        </form>
      )}
      {locked && <div class="sentix-card-footnote">Submitted · locked</div>}
    </div>
  );
}

/**
 * The `options` block drawn as a list of buttons (the default `display`). A single pick submits on
 * tap; `multiple` shows checkboxes and a Confirm button that stays disabled until the picks pass
 * the block's rules (`required`, `validations.min`/`max`). `defaultValue` pre-selects.
 */
function OptionsCard({
  block,
  answer,
  locked,
  primaryColor,
  onSubmit,
}: {
  block: OptionsBlock;
  answer?: string | string[];
  locked: boolean;
  primaryColor: string;
  onSubmit: (value: string | string[], displayText: string) => void;
}) {
  const { label, options } = block;
  const multiple = block.multiple === true;
  // Local, in-progress selection for the multi-select case (nothing to submit yet, so there's
  // no `answer` prop to reflect), starting from the block's `defaultValue`. A single pick submits
  // immediately, so for it a default is shown as highlighted and gets its own Confirm button
  // (below), so the visitor can accept it as is without having to tap it.
  const [pendingSelection, setPendingSelection] = useState<string[]>(() =>
    block.defaultValue === undefined ? [] : Array.isArray(block.defaultValue) ? block.defaultValue : [block.defaultValue],
  );
  // Whether the picks so far satisfy `required` and `validations.min`/`max` (the same check a
  // server runs); Confirm stays disabled until they do.
  const issue = multiple ? validateAnswer(block, pendingSelection) : null;

  // The *displayed* selection always prefers the authoritative `answer` prop once one exists,
  // falling back to the local in-progress selection only while nothing has been submitted yet.
  // Deliberately NOT seeded from `answer` via useState's initial value — that only runs once at
  // mount, so if this component was already mounted (unlocked) when the answer arrived, local
  // state would never pick it up and the just-picked option would render as unselected until
  // something else (e.g. closing and reopening the window, which remounts this component)
  // forced a fresh read of `answer`. Reading `answer` directly on every render fixes that.
  const effectiveSelection = answer !== undefined ? (Array.isArray(answer) ? answer : [answer]) : pendingSelection;
  const isSelected = (value: string) => effectiveSelection.includes(value);
  /** The prefilled option of a single-choice list, offered for one-tap confirmation. */
  const prefilledOption =
    !multiple && typeof block.defaultValue === "string" ? options.find((o) => o.value === block.defaultValue) : undefined;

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
    <div class="sentix-card sentix-card-options">
      <div class="sentix-card-label">
        <InlineText text={label} />
        {multiple ? " · choose one or more" : ""}
      </div>
      {!locked && <CardHint hint={block.hint} />}
      <div class="sentix-options-list">
        {options.map((option) => {
          const active = isSelected(option.value);
          return (
            <button
              type="button"
              key={option.value}
              class={`sentix-option${active ? " sentix-option-active" : ""}${locked && !active ? " sentix-option-dimmed" : ""}`}
              style={active ? { borderColor: primaryColor, color: primaryColor, background: `color-mix(in oklch, ${primaryColor} 12%, white)` } : undefined}
              disabled={locked}
              title={active ? `Selected: ${option.label}` : option.label}
              aria-pressed={active}
              onClick={() => choose(option.value)}
            >
              {/* Multi-select gets a checkbox-shaped indicator, single-select a radio-shaped
                  one — the option list looks distinguishably "pick many" vs "pick one" even
                  before the user touches anything. */}
              <span class={`sentix-option-mark${multiple ? " sentix-option-mark-box" : " sentix-option-mark-radio"}${active ? " sentix-option-mark-active" : ""}`} style={active ? { borderColor: primaryColor, background: multiple ? primaryColor : "transparent" } : undefined}>
                {active && (multiple ? <CheckIcon size={11} color="white" /> : <span class="sentix-option-mark-dot" style={{ background: primaryColor }} />)}
              </span>
              <span class="sentix-option-label">
                {option.label}
                {/* Optional muted second line (e.g. a one-sentence explanation of the choice). */}
                {option.description && <span class="sentix-option-description">{option.description}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {multiple && !locked && (
        <button
          type="button"
          class="sentix-card-submit-wide"
          title={issue ? issue.message : "Confirm selection"}
          disabled={issue !== null}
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
      {prefilledOption && !locked && answer === undefined && (
        <button
          type="button"
          class="sentix-card-submit-wide"
          title={`Confirm: ${prefilledOption.label}`}
          style={{ background: primaryColor }}
          onClick={() => onSubmit(prefilledOption.value, prefilledOption.label)}
        >
          Confirm ({prefilledOption.label})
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
  block,
  strings,
  answer,
  locked,
  primaryColor,
  attachments,
  onReview,
  onSubmit,
}: {
  /** The block as sent: `accept`, `multiple`, `required`, `combine` and `validations` (`min`/`max`
   *  file count, `maxSizeMB` per file) are all read from it. */
  block: AttachmentRequestBlock;
  strings?: Record<string, string>;
  answer?: string[];
  locked: boolean;
  primaryColor: string;
  attachments?: AttachmentsFeatureConfig;
  /** Lets the host's `FormEvent` listeners change the picked files before anything is done to
   *  them (see `SentixWidgetImpl.reviewFiles`). Resolves to the files to carry on with. */
  onReview?: (files: File[]) => Promise<File[]>;
  onSubmit: (files: OptimizedAttachment[]) => void;
}) {
  const { label, accept, combine } = block;
  const multiple = block.multiple === true;
  const maxFiles = block.validations?.max !== undefined ? Number(block.validations.max) : undefined;
  const maxSizeMB = block.validations?.maxSizeMB;
  const [previews, setPreviews] = useState<AttachmentPreview[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  /** True from pressing Send until the files are handed over: the host's listeners run, then the
   *  merge or the re-encode (decoding and encoding can take a moment on a phone). */
  const [combining, setCombining] = useState(false);
  // Send stays disabled until the files pass the same check a server runs: enough files, none too
  // large. An optional request can also be sent empty, which skips it.
  const issue = validateAnswer(block, previews.map((p) => p.file));
  const acceptAttr = acceptToMimePatterns(accept)?.join(",");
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
    // The picked files are kept exactly as chosen. Nothing is re-encoded here any more: the host's
    // `FormEvent` listeners get the raw files first (on Send), and the widget's own compression
    // or `combine` merge runs on whatever they hand back (see `submit`).
    const newPreviews = files.map((file) => {
      const isImage = file.type.startsWith("image/");
      return { file, isImage, previewUrl: isImage ? URL.createObjectURL(file) : undefined };
    });
    // Appended, not replaced — a mobile user picking one photo per tap (the realistic way to
    // "multi-select" on a phone, where holding ctrl/cmd to multi-select in the OS picker isn't
    // an option) needs each tap to add to the running selection, not overwrite it.
    setPreviews((prev) => [...prev, ...newPreviews]);
    filePickerKey.current += 1;
  };

  /**
   * Sends the selection, in this order: the host's `FormEvent` listeners see the raw files first
   * (and may replace them), then the widget works on whatever they returned. A normal request
   * re-encodes images to AVIF/WebP and structurally recompresses PDFs, see the design doc →
   * "## Attachments" → "### Frontend optimization" (a no-op for file types neither built-in
   * handles, and the original file is kept on any failure, including a configured
   * attachmentCompressor declining, throwing, or timing out). A combine request merges the pictures
   * into one instead, skipping the per-file re-encode because the merge encodes everything once, in
   * the format the flow asked for. A failed merge shows its reason on the card and sends nothing.
   */
  const submit = async () => {
    setCombining(true);
    setError(undefined);
    const reviewed = onReview ? await onReview(previews.map((p) => p.file)) : previews.map((p) => p.file);
    // An optional request sent empty (the user skipped it): nothing to re-encode or merge.
    if (reviewed.length === 0) {
      setCombining(false);
      onSubmit([]);
      return;
    }
    if (!combine) {
      const optimized = await Promise.all(reviewed.map((f) => optimizeAttachment(f, attachments)));
      setCombining(false);
      onSubmit(optimized);
      return;
    }
    const limitMB = maxSizeMB ?? attachments?.maxSizeMB;
    const result = await combineImages(
      reviewed,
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
    <div class="sentix-card">
      <div class="sentix-card-label"><InlineText text={label} /></div>
      {!locked && <CardHint hint={block.hint} />}
      {locked ? (
        previews.length > 0 ? (
          // Same component instance survived the lock transition (see the OptionsCard fix's
          // comment on why that matters) — real thumbnails are still available.
          <div class="sentix-attachment-thumbs">
            {previews.map((p) => (
              <AttachmentThumb key={p.file.name} preview={p} />
            ))}
          </div>
        ) : (
          <div class="sentix-card-answer">
            <span>{(answer ?? []).join(", ")}</span>
            <CheckIcon color="oklch(65% 0.15 150)" />
          </div>
        )
      ) : (
        <div class="sentix-attachment-picker">
          {previews.length > 0 && (
            <div class="sentix-attachment-thumbs">
              {previews.map((p) => (
                <AttachmentThumb key={p.file.name} preview={p} onRemove={() => removeFile(p)} />
              ))}
            </div>
          )}
          {showPicker ? (
            <label class="sentix-attachment-choose" title="Choose file(s)">
              <input
                key={filePickerKey.current}
                type="file"
                class="sentix-attachment-input"
                accept={acceptAttr}
                multiple={multiple}
                onChange={(e) => handleFiles((e.target as HTMLInputElement).files)}
              />
              Choose file{multiple ? "s" : ""}
            </label>
          ) : (
            <div class="sentix-card-hint">Maximum reached — remove a file to choose another.</div>
          )}
          <div class="sentix-card-hint">
            Accepts {Array.isArray(accept) ? accept.join(", ") : accept}
            {multiple ? " · multiple files" : ""}
            {effectiveMaxFiles ? ` · up to ${effectiveMaxFiles}` : ""}
            {maxSizeMB ? ` · max ${maxSizeMB} MB each` : ""}
          </div>
          {error && <div class="sentix-attachment-error">{error}</div>}
          {(previews.length > 0 || block.required === false) && (
            <button
              type="button"
              class="sentix-card-submit-wide"
              title={issue ? issue.message : "Send file(s)"}
              style={{ background: primaryColor }}
              disabled={combining || issue !== null}
              onClick={() => void submit()}
            >
              {combining
                ? "Working…"
                : previews.length === 0
                  ? "Skip"
                  : combine && previews.length > 1
                    ? `Combine and send ${previews.length} pictures`
                    : `Send ${previews.length} file${previews.length > 1 ? "s" : ""}`}
            </button>
          )}
        </div>
      )}
      {locked && <div class="sentix-card-footnote">Sent · locked</div>}
    </div>
  );
}

function AttachmentThumb({ preview, onRemove }: { preview: AttachmentPreview; onRemove?: () => void }) {
  const extension = preview.file.name.split(".").pop()?.toUpperCase() ?? "FILE";
  return (
    <div class="sentix-attachment-thumb" title={preview.file.name}>
      <div class="sentix-attachment-thumb-image-wrap">
        {preview.previewUrl ? (
          <img src={preview.previewUrl} alt={preview.file.name} class="sentix-attachment-thumb-img" />
        ) : (
          <div class="sentix-attachment-thumb-badge">{extension}</div>
        )}
        {onRemove && (
          <button type="button" class="sentix-attachment-thumb-remove" title="Remove file" aria-label="Remove file" onClick={onRemove}>
            <CloseIcon size={10} color="white" />
          </button>
        )}
      </div>
      <div class="sentix-attachment-thumb-name">{preview.file.name}</div>
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
