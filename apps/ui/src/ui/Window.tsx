import { h } from "preact";
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import type { WidgetState } from "../state.js";
import { hasPendingForm } from "../state.js";
import type { ChatbotWidgetImpl } from "../widget.js";
import { Header } from "./Header.js";
import { MessageList } from "./MessageList.js";
import { Composer } from "./Composer.js";
import { Rating } from "./Rating.js";
import { ConfirmDialog } from "./ConfirmDialog.js";

interface WindowProps {
  widget: ChatbotWidgetImpl;
  state: WidgetState;
  primaryColor: string;
  agentDescription?: string;
  composerPlaceholder?: string;
  endChatWarning?: string;
  formPendingPlaceholder?: string;
  /** `features.lockInputOnFormRequest`, resolved to its effective (default-applied)
   *  boolean by `App.tsx` — see that field's doc comment on `widget-config.ts`. */
  lockInputOnFormRequest: boolean;
  ratingEnabled: boolean;
  /** `features.feedback`, resolved to its effective boolean by `App.tsx` — gates `Rating`'s
   *  optional free-text field, not the star rating itself (that's always available whenever
   *  `ratingEnabled` is true). */
  feedbackEnabled: boolean;
  /** `features.attachments`, forwarded to `Composer` — see that component's doc comment. */
  attachments?: AttachmentsFeatureConfig;
  /** `i18n.strings`, forwarded to `MessageList` for the retry label and block messages. */
  strings?: Record<string, string>;
}

/**
 * The conversation panel: header + message list + composer/rating footer. Rendered both as the
 * floating popup (`.sentix-window-floating`) and inline in embedded mode (`.sentix-window-embedded`) —
 * same component either way, only the outer positioning class differs (see `App.tsx`), matching
 * `mode`/`fullscreen` being independent axes per the design doc → "## Method surface".
 */
export function Window({
  widget,
  state,
  primaryColor,
  agentDescription,
  composerPlaceholder,
  endChatWarning,
  formPendingPlaceholder,
  lockInputOnFormRequest,
  ratingEnabled,
  feedbackEnabled,
  attachments,
  strings,
}: WindowProps) {
  // A pending, unanswered question disables the composer — otherwise the user can type past it
  // instead of answering it, silently bypassing whatever client-side validation that question
  // carried. See features.lockInputOnFormRequest's doc comment on widget-config.ts.
  const formPending = lockInputOnFormRequest && hasPendingForm(state.transcript);

  return (
    <div class="sentix-window">
      <Header
        agentIdentity={state.agentIdentity}
        agentState={state.agentState}
        agentDescription={agentDescription}
        primaryColor={primaryColor}
        mode={state.mode}
        fullscreen={state.fullscreen}
        ended={state.ended}
        onEnterFullscreen={() => widget.enterFullscreen()}
        onExitFullscreen={() => widget.exitFullscreen()}
        onCloseWindow={() => widget.closeWindow()}
        onRequestEndConversation={() => widget.requestEndConversationFromUi()}
      />
      <MessageList
        transcript={state.transcript}
        agentIdentity={state.agentIdentity}
        primaryColor={primaryColor}
        onAnswerBlock={(itemId, value, displayText, files) => widget.answerUiBlock(itemId, value, displayText, files)}
        onReviewFiles={(itemId, files) => widget.reviewFiles(itemId, files)}
        onLinkClick={(link) => widget.handleLinkClick(link)}
        attachments={attachments}
        onRetry={(itemId) => widget.retryFromError(itemId)}
        strings={strings}
      />
      {state.ended && ratingEnabled ? (
        <Rating primaryColor={primaryColor} submitted={state.ratingSubmitted} showFeedback={feedbackEnabled} onSubmit={(score, feedback) => widget.submitRating(score, feedback)} />
      ) : (
        <Composer
          locked={state.composerLocked || state.ended || formPending}
          agentName={state.agentIdentity.name}
          primaryColor={primaryColor}
          placeholder={composerPlaceholder}
          // Only overrides the placeholder when the *reason* for being locked is the pending
          // form specifically — if composerLocked is also true (e.g. both happen to apply at
          // once), the pending-form copy still makes sense ("answer above" remains true either
          // way), so no need to pick one reason over the other here.
          lockedPlaceholder={formPending ? (formPendingPlaceholder ?? "Please respond using the form above") : undefined}
          maxUserInputTokens={state.maxUserInputTokens}
          onSubmit={(content) => widget.submitUserText(content)}
        />
      )}
      {state.confirmingEndChat && (
        <ConfirmDialog
          message={endChatWarning ?? "End this conversation? You won't be able to continue it after this."}
          primaryColor={primaryColor}
          onConfirm={() => widget.confirmEndConversationFromUi()}
          onCancel={() => widget.cancelEndConversationFromUi()}
        />
      )}
    </div>
  );
}
