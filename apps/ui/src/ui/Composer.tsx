import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { estimateTokens } from "@sentix-ai/protocol";
import { SendIcon } from "./icons.js";
import type { Translate } from "./strings.js";

/** Only show the "X/Y tokens" counter once the user is getting close to the limit — a running
 *  count on every short message would just be visual noise for the overwhelming common case. */
const TOKEN_COUNTER_THRESHOLD = 0.8;

/** Line-height the `<textarea>` below is styled with (`.sentix-composer-textarea` in `styles.ts`) —
 *  kept as a constant here too since the auto-grow effect needs to compute a pixel cap from it,
 *  not just leave sizing entirely to CSS. Must stay in sync with that rule. */
const COMPOSER_LINE_HEIGHT_PX = 20;
/** How many lines the composer grows to before it stops growing and scrolls internally instead —
 *  matches WhatsApp's own compose-box behavior (grows for a few lines, then scrolls). */
const COMPOSER_MAX_VISIBLE_LINES = 4;

interface ComposerProps {
  locked: boolean;
  agentName: string;
  primaryColor: string;
  t: Translate;
  /** Overrides the locked-state placeholder — used when `locked` is true for a reason other
   *  than "waiting for the agent's reply" (currently: `features.lockInputOnFormRequest`,
   *  see `Window.tsx`). Falls back to the original "Waiting for {name}'s reply…" copy when
   *  unset, so the default `lockInputOnceUserResponded` behavior is unchanged. */
  lockedPlaceholder?: string;
  /**
   * The server-authoritative input-length limit (`WidgetState.maxUserInputTokens`, from
   * `SentixWidgetImpl`'s handshake fetch) — UX only, same "hint, not a trust boundary" caveat
   * `attachments.accept`/`multiple` already carries; real enforcement is server-side
   * (`GuardrailsConfig.executionLimits.maxUserInputTokens`). Compared against
   * `@sentix-ai/protocol`'s `estimateTokens(value)`, the same approximation the backend itself
   * uses, so the composer's own sense of "under the limit" never disagrees with what the
   * backend will actually accept.
   */
  maxUserInputTokens: number;
  /** @param content - The typed text, submitted as-is. */
  onSubmit: (content: string) => void;
}

/**
 * The text-entry bar — matches both states shown in `design/phase1-wireframes/Main.dc.html`:
 * enabled (normal typing) and locked (dashed border, disabled send button). What locked
 * *means* varies by cause (`lockInputOnceUserResponded`, `lockInputOnFormRequest`, or the
 * conversation having ended) — this component doesn't know or care which; it just renders
 * whatever `locked`/`lockedPlaceholder` it's given, computed upstream by `Window.tsx`.
 *
 * Carries no attachment affordance of its own — a user attaches a file only in answer to an
 * agent-posed `attachment_request` card (`MessageItem.tsx`'s `AttachmentCard`), never
 * speculatively from here. See the design doc → "## Attachments".
 */
export function Composer({ locked, agentName, primaryColor, t, lockedPlaceholder, maxUserInputTokens, onSubmit }: ComposerProps) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const estimatedTokens = estimateTokens(value);
  const overLimit = estimatedTokens > maxUserInputTokens;
  const showTokenCounter = estimatedTokens >= maxUserInputTokens * TOKEN_COUNTER_THRESHOLD;

  // Auto-grow the textarea as the user types — up to COMPOSER_MAX_VISIBLE_LINES, matching
  // WhatsApp's own compose box. Height is reset to "auto" first so `scrollHeight` reflects the
  // *current* content (shrinking back down after deleting text), then clamped to the max pixel
  // height; once content exceeds that cap, internal scrolling takes over instead of growing
  // further. Runs on every `value` change (including the reset to "" after a successful submit)
  // and on every `locked` flip — e.g. a pending `ui_block` can lock the composer mid-type,
  // before the in-progress text is ever cleared from state; the rendered value drops to "" via
  // the `locked ? "" : value` prop below regardless, and this needs to re-measure against that
  // rendered value rather than staying sized for text that's no longer showing.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const maxHeightPx = COMPOSER_LINE_HEIGHT_PX * COMPOSER_MAX_VISIBLE_LINES;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxHeightPx)}px`;
    el.style.overflowY = el.scrollHeight > maxHeightPx ? "auto" : "hidden";
  }, [value, locked]);

  const submit = () => {
    const trimmed = value.trim();
    if (locked || overLimit || !trimmed) return;
    onSubmit(trimmed);
    setValue("");
  };

  return (
    <div class="sentix-composer-wrap">
      <div class="sentix-composer">
        <div class={`sentix-composer-input-wrap${locked ? " sentix-composer-locked" : ""}`}>
          <textarea
            ref={textareaRef}
            class="sentix-composer-input sentix-composer-textarea"
            rows={1}
            value={locked ? "" : value}
            disabled={locked}
            placeholder={locked ? (lockedPlaceholder ?? t("composerWaiting", { name: agentName })) : t("composerPlaceholder")}
            onInput={(e) => setValue((e.target as HTMLTextAreaElement).value)}
            onKeyDown={(e) => {
              // Enter sends; Shift+Enter inserts a newline — same split WhatsApp uses so a
              // multi-line message can still be composed without every Enter firing a send.
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {!locked && showTokenCounter && (
            <div class={`sentix-composer-token-counter${overLimit ? " sentix-composer-token-counter-over" : ""}`}>
              {estimatedTokens}/{maxUserInputTokens}
            </div>
          )}
        </div>
        <button
          type="button"
          class="sentix-composer-send"
          style={!locked && !overLimit && value.trim() ? { background: primaryColor } : undefined}
          disabled={locked || overLimit || !value.trim()}
          title={overLimit ? t("sendTooLong") : t("sendLabel")}
          aria-label={t("sendLabel")}
          onClick={submit}
        >
          <SendIcon color={!locked && !overLimit && value.trim() ? "white" : undefined} />
        </button>
      </div>
    </div>
  );
}
