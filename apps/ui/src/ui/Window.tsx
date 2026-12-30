import { h } from "preact";
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import type { WidgetState } from "../state.js";
import { hasPendingForm } from "../state.js";
import type { SentixWidgetImpl } from "../widget.js";
import { Header } from "./Header.js";
import { MessageList } from "./MessageList.js";
import { Composer } from "./Composer.js";
import { Rating } from "./Rating.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { makeTranslate } from "./strings.js";

interface WindowProps {
  widget: SentixWidgetImpl;
  state: WidgetState;
  primaryColor: string;
  agentDescription?: string;
  /** `features.showEndChatOnClose`, default applied: the close button offers "End chat". */
  showEndChatOnClose: boolean;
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
  showEndChatOnClose,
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
  const t = makeTranslate(strings);
  const floating = state.mode === "floating";
  // The "typing…" dots: a turn is running but nothing from the bot is on screen yet (the last thing
  // shown is the visitor's own message or answer, or nothing at all).
  const last = state.transcript[state.transcript.length - 1];
  const typing = state.activeTurnId !== null && !state.ended && (!last || last.kind === "user_text" || (last.kind === "ui_block" && last.locked));

  return (
    <div class="sentix-window">
      <Header
        agentIdentity={state.agentIdentity}
        agentState={state.agentState}
        agentDescription={agentDescription}
        primaryColor={primaryColor}
        fullscreen={state.fullscreen}
        // An embedded widget has no popup to hide, so its close button exists only to reach "End chat".
        showClose={floating || (showEndChatOnClose && !state.ended)}
        t={t}
        onEnterFullscreen={() => widget.enterFullscreen()}
        onExitFullscreen={() => widget.exitFullscreen()}
        onRequestClose={() => widget.requestCloseFromUi()}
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
        typing={typing}
        typingLabel={t("typingLabel")}
      />
      {state.ended && ratingEnabled ? (
        <Rating primaryColor={primaryColor} submitted={state.ratingSubmitted} showFeedback={feedbackEnabled} t={t} onSubmit={(score, feedback) => widget.submitRating(score, feedback)} />
      ) : (
        <Composer
          locked={state.composerLocked || state.ended || formPending}
          agentName={state.agentIdentity.name}
          primaryColor={primaryColor}
          t={t}
          // Only overrides the placeholder when the *reason* for being locked is the pending
          // form specifically — if composerLocked is also true (e.g. both happen to apply at
          // once), the pending-form copy still makes sense ("answer above" remains true either
          // way), so no need to pick one reason over the other here.
          lockedPlaceholder={formPending ? t("formPendingPlaceholder") : undefined}
          maxUserInputTokens={state.maxUserInputTokens}
          onSubmit={(content) => widget.submitUserText(content)}
        />
      )}
      {state.closePrompting && (
        <ConfirmDialog
          message={t("closePromptMessage")}
          primaryColor={primaryColor}
          // Embedded: there is no popup to hide, so the neutral choice just closes the question.
          secondary={floating ? { label: t("hidePopup"), onClick: () => widget.closeWindow() } : { label: t("keepChatting"), onClick: () => widget.cancelCloseFromUi() }}
          primary={{ label: t("endChat"), onClick: () => widget.requestEndConversationFromUi() }}
          onDismiss={() => widget.cancelCloseFromUi()}
        />
      )}
      {state.confirmingEndChat && (
        <ConfirmDialog
          message={t("endChatWarning")}
          primaryColor={primaryColor}
          secondary={{ label: t("keepChatting"), onClick: () => widget.cancelEndConversationFromUi() }}
          primary={{ label: t("endChat"), onClick: () => widget.confirmEndConversationFromUi() }}
          onDismiss={() => widget.cancelEndConversationFromUi()}
        />
      )}
    </div>
  );
}
