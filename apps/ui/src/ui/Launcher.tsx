import { h } from "preact";
import { ChatBubbleIcon } from "./icons.js";
import { toImageSrc, type Translate } from "./strings.js";

interface LauncherProps {
  primaryColor: string;
  position: "bottom-right" | "bottom-left";
  /** `appearance.chatIcon`: an image address or inline `<svg>`; unset draws the built-in mark. */
  chatIcon?: string;
  t: Translate;
  onClick: () => void;
}

/**
 * The collapsed floating bubble shown when the widget window is closed — matches
 * `design/phase1-wireframes/Launcher.dc.html`. Only rendered in floating mode; embedded mode has
 * no launcher, the window is always inline (see `Window.tsx`/`App.tsx`).
 */
export function Launcher({ primaryColor, position, chatIcon, t, onClick }: LauncherProps) {
  const iconSrc = toImageSrc(chatIcon);
  return (
    <button
      type="button"
      class="sentix-launcher"
      style={{ [position === "bottom-right" ? "right" : "left"]: "24px", background: primaryColor }}
      onClick={onClick}
      title={t("launcherLabel")}
      aria-label={t("launcherLabel")}
    >
      {iconSrc ? <img class="sentix-launcher-img" src={iconSrc} alt="" width={30} height={30} /> : <ChatBubbleIcon size={26} color="white" />}
    </button>
  );
}
