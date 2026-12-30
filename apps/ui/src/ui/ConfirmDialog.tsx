import { h } from "preact";
import { useEffect, useRef } from "preact/hooks";

/** One button of a {@link ConfirmDialog}. */
export interface DialogAction {
  label: string;
  onClick: () => void;
}

interface ConfirmDialogProps {
  message: string;
  primaryColor: string;
  /** The safe, neutral choice (keep chatting, hide the popup). Drawn muted, on the left. */
  secondary: DialogAction;
  /** The choice that changes something (end the chat). Drawn in `primaryColor`, on the right. */
  primary: DialogAction;
  /** Escape or a click outside the card: close the dialog without choosing. */
  onDismiss: () => void;
}

/**
 * The two-choice overlay used twice: "Hide popup / End chat" after the header's close button, and
 * "Keep chatting / End chat" when `features.confirmBeforeEndingChat` is on. `message` and both
 * labels are always host-overridable copy (`i18n.strings`); this component only renders them.
 * Focus moves to the neutral button when it opens so a stray Enter never ends a chat, and Escape or
 * a click on the backdrop dismisses it.
 */
export function ConfirmDialog({ message, primaryColor, secondary, primary, onDismiss }: ConfirmDialogProps) {
  const secondaryRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    secondaryRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDismiss]);

  return (
    <div
      class="sentix-confirm-overlay"
      role="alertdialog"
      aria-modal="true"
      aria-label={message}
      // Only a click on the backdrop itself dismisses; a click inside the card bubbles up here too.
      onClick={(e) => {
        if (e.target === e.currentTarget) onDismiss();
      }}
    >
      <div class="sentix-confirm-card">
        <div class="sentix-confirm-message">{message}</div>
        <div class="sentix-confirm-actions">
          <button type="button" ref={secondaryRef} class="sentix-confirm-cancel" onClick={secondary.onClick}>
            {secondary.label}
          </button>
          <button type="button" class="sentix-confirm-end" style={{ background: primaryColor }} onClick={primary.onClick}>
            {primary.label}
          </button>
        </div>
      </div>
    </div>
  );
}
