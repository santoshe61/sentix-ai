import { h } from "preact";
import type { ChatbotConfigOptions } from "@sentix-ai/types";
import type { WidgetStore } from "../state.js";
import type { ChatbotWidgetImpl } from "../widget.js";
import { useWidgetState } from "./use-widget-state.js";
import { Launcher } from "./Launcher.js";
import { Window } from "./Window.js";
import { MediaConfigContext } from "./MediaCard.js";

export interface AppProps {
  widget: ChatbotWidgetImpl;
  store: WidgetStore;
  config: ChatbotConfigOptions;
}

/**
 * Root component for one widget instance. Purely a layout decision on top of `WidgetState` —
 * all the actual state transitions live on `ChatbotWidgetImpl` (see that file's doc comment);
 * this component and everything under `ui/` only ever read state and call back into `widget`.
 *
 * Layout rules, matching the design doc → "## Method surface":
 * - **floating** mode: `Launcher` bubble when the window is closed, the popup `Window` when open.
 * - **embedded** mode: `Window` is always inline, no launcher — it's part of the page layout.
 * - **fullscreen**: a layerable overlay independent of `mode`/`windowOpen` — when true, `Window`
 *   renders as a full-viewport overlay on top of whichever base layout was active underneath.
 */
export function App({ widget, store, config }: AppProps) {
  const state = useWidgetState(store);
  const primaryColor = config.appearance.primaryColor ?? "#6D5EF5";
  const themeClass = config.appearance.theme === "dark" ? "sentix-dark" : config.appearance.theme === "light" ? "sentix-light" : "sentix-auto";
  const positionClass = state.mode === "floating" ? (config.appearance.position === "bottom-left" ? "sentix-pos-left" : "sentix-pos-right") : "";

  const windowNode = (
    <MediaConfigContext.Provider value={config.media}>
    <Window
      widget={widget}
      state={state}
      primaryColor={primaryColor}
      agentDescription={config.identity.description}
      composerPlaceholder={config.i18n?.strings?.composerPlaceholder}
      endChatWarning={config.i18n?.strings?.endChatWarning}
      formPendingPlaceholder={config.i18n?.strings?.formPendingPlaceholder}
      lockInputOnFormRequest={config.features?.lockInputOnFormRequest !== false}
      ratingEnabled={config.features?.rating !== false}
      feedbackEnabled={config.features?.feedback !== false}
      attachments={config.features?.attachments}
      strings={config.i18n?.strings}
    />
    </MediaConfigContext.Provider>
  );

  if (state.fullscreen) {
    return (
      <div class={`sentix-root ${themeClass}`}>
        <div class="sentix-fullscreen-overlay">{windowNode}</div>
      </div>
    );
  }

  if (state.mode === "embedded") {
    return <div class={`sentix-root ${themeClass} sentix-embedded`}>{windowNode}</div>;
  }

  return (
    <div class={`sentix-root ${themeClass}`}>
      {state.windowOpen ? (
        <div class={`sentix-floating-window ${positionClass}`}>{windowNode}</div>
      ) : (
        <Launcher primaryColor={primaryColor} position={config.appearance.position ?? "bottom-right"} onClick={() => widget.openWindow()} />
      )}
    </div>
  );
}
