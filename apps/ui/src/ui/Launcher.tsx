import { h } from "preact";
import { ChatBubbleIcon } from "./icons.js";

interface LauncherProps {
  primaryColor: string;
  position: "bottom-right" | "bottom-left";
  onClick: () => void;
}

/**
 * The collapsed floating bubble shown when the widget window is closed — matches
 * `design/phase1-wireframes/Launcher.dc.html`. Only rendered in floating mode; embedded mode has
 * no launcher, the window is always inline (see `Window.tsx`/`App.tsx`).
 */
export function Launcher({ primaryColor, position, onClick }: LauncherProps) {
  return (
    <button
      type="button"
      class="sentix-launcher"
      style={{ [position === "bottom-right" ? "right" : "left"]: "24px", background: primaryColor }}
      onClick={onClick}
      title="Open chat"
      aria-label="Open chat"
    >
      <ChatBubbleIcon size={26} color="white" />
    </button>
  );
}
