import { h } from "preact";

interface ConfirmDialogProps {
  message: string;
  primaryColor: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The warning/confirm overlay shown before `endConversation()` actually fires from the header's
 * "end chat" button (see `ChatbotWidgetImpl.requestEndConversationFromUi`). `message` is always
 * customer-authored copy (`i18n.strings.endChatWarning`, falling back to a built-in default in
 * `Window.tsx`) — this component only renders it, never invents wording of its own.
 */
export function ConfirmDialog({ message, primaryColor, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <div class="cb-confirm-overlay" role="alertdialog" aria-modal="true">
      <div class="cb-confirm-card">
        <div class="cb-confirm-message">{message}</div>
        <div class="cb-confirm-actions">
          <button type="button" class="cb-confirm-cancel" title="Keep chatting" onClick={onCancel}>
            Keep chatting
          </button>
          <button type="button" class="cb-confirm-end" title="End the conversation" style={{ background: primaryColor }} onClick={onConfirm}>
            End chat
          </button>
        </div>
      </div>
    </div>
  );
}
