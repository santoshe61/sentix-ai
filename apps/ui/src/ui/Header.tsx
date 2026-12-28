import { h } from "preact";
import type { WidgetState } from "../state.js";
import { ChatBubbleIcon, CloseIcon, CollapseIcon, EndChatIcon, ExpandIcon } from "./icons.js";

interface HeaderProps {
  agentIdentity: WidgetState["agentIdentity"];
  agentState?: WidgetState["agentState"];
  agentDescription?: string;
  primaryColor: string;
  mode: WidgetState["mode"];
  fullscreen: boolean;
  ended: boolean;
  onEnterFullscreen: () => void;
  onExitFullscreen: () => void;
  onCloseWindow: () => void;
  onRequestEndConversation: () => void;
}

/**
 * Avatar + name/status + fullscreen/close/end-chat controls — matches the header block in
 * `design/phase1-wireframes/Main.dc.html`. `closeWindow` (hide the popup) and `endConversation`
 * (end the chat, trigger rating) are two separate buttons on purpose: they're documented as
 * distinct, non-overlapping actions (the design doc → "## Method surface"), never
 * collapsed into one "X" the way a naive `close()` would.
 */
export function Header({
  agentIdentity,
  agentState,
  agentDescription,
  primaryColor,
  mode,
  fullscreen,
  ended,
  onEnterFullscreen,
  onExitFullscreen,
  onCloseWindow,
  onRequestEndConversation,
}: HeaderProps) {
  const statusLabel = agentState?.label ?? agentDescription ?? "AI Assistant";
  return (
    <div class="sentix-header">
      <div class="sentix-header-avatar" style={{ background: `color-mix(in oklch, ${primaryColor} 14%, white)`, borderColor: `color-mix(in oklch, ${primaryColor} 35%, white)` }}>
        {agentIdentity.avatar ? (
          <img src={agentIdentity.avatar} alt="" width={22} height={22} style={{ borderRadius: "50%" }} />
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
      {!ended && (
        <button type="button" class="sentix-btn-ghost" title="End chat" aria-label="End chat" onClick={onRequestEndConversation}>
          <EndChatIcon size={15} />
        </button>
      )}
      <button
        type="button"
        class="sentix-btn-ghost"
        title={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        onClick={fullscreen ? onExitFullscreen : onEnterFullscreen}
      >
        {fullscreen ? <CollapseIcon /> : <ExpandIcon />}
      </button>
      {mode === "floating" && (
        <button type="button" class="sentix-btn-ghost" title="Close window" aria-label="Close window" onClick={onCloseWindow}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}
