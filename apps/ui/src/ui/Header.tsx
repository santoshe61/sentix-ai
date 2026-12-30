import { h } from "preact";
import type { WidgetState } from "../state.js";
import { ChatBubbleIcon, CloseIcon, CollapseIcon, ExpandIcon } from "./icons.js";
import { toImageSrc, type Translate } from "./strings.js";

interface HeaderProps {
  agentIdentity: WidgetState["agentIdentity"];
  agentState?: WidgetState["agentState"];
  agentDescription?: string;
  primaryColor: string;
  fullscreen: boolean;
  /** False when the close button would do nothing (embedded mode with no chat left to end). */
  showClose: boolean;
  t: Translate;
  onEnterFullscreen: () => void;
  onExitFullscreen: () => void;
  onRequestClose: () => void;
}

/**
 * Avatar + name/status + exactly two controls: maximize/restore and close. Close does not decide
 * anything itself: `SentixWidgetImpl.requestCloseFromUi` either hides the popup or opens the
 * "Hide popup / End chat" choice, depending on `features.showEndChatOnClose`. Every label is an
 * `i18n.strings` key (see `strings.ts`).
 */
export function Header({
  agentIdentity,
  agentState,
  agentDescription,
  primaryColor,
  fullscreen,
  showClose,
  t,
  onEnterFullscreen,
  onExitFullscreen,
  onRequestClose,
}: HeaderProps) {
  const statusLabel = agentState?.label ?? agentDescription ?? t("statusDefault");
  const avatarSrc = toImageSrc(agentIdentity.avatar);
  const fullscreenLabel = fullscreen ? t("restoreLabel") : t("maximizeLabel");
  return (
    <div class="sentix-header">
      <div class="sentix-header-avatar" style={{ background: `color-mix(in oklch, ${primaryColor} 14%, white)`, borderColor: `color-mix(in oklch, ${primaryColor} 35%, white)` }}>
        {avatarSrc ? (
          <img src={avatarSrc} alt="" width={22} height={22} style={{ borderRadius: "50%", objectFit: "cover" }} />
        ) : (
          <ChatBubbleIcon size={18} color={primaryColor} />
        )}
      </div>
      <div class="sentix-header-text">
        <div class="sentix-header-name">{agentIdentity.name}</div>
        <div class="sentix-header-status">
          <span class="sentix-status-dot" />
          <span>{statusLabel}</span>
        </div>
      </div>
      <button type="button" class="sentix-btn-ghost" title={fullscreenLabel} aria-label={fullscreenLabel} onClick={fullscreen ? onExitFullscreen : onEnterFullscreen}>
        {fullscreen ? <CollapseIcon /> : <ExpandIcon />}
      </button>
      {showClose && (
        <button type="button" class="sentix-btn-ghost" title={t("closeLabel")} aria-label={t("closeLabel")} onClick={onRequestClose}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
