import { h } from "preact";
import type { SentixConfigOptions } from "@sentix-ai/types";
import type { WidgetStore } from "../state.js";
import type { SentixWidgetImpl } from "../widget.js";
import { useWidgetState } from "./use-widget-state.js";
import { Launcher } from "./Launcher.js";
import { Window } from "./Window.js";
import { MediaConfigContext } from "./MediaCard.js";
import { makeTranslate } from "./strings.js";

export interface AppProps {
  widget: SentixWidgetImpl;
  store: WidgetStore;
  config: SentixConfigOptions;
}

/**
 * Root component for one widget instance. Purely a layout decision on top of `WidgetState` —
 * all the actual state transitions live on `SentixWidgetImpl` (see that file's doc comment);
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
  // Motion is on unless switched off; the stylesheet also drops it for `prefers-reduced-motion`.
  const animClass = config.appearance.animations === false ? "" : " sentix-anim";
  const rootStyle = { "--sentix-primary": primaryColor };
  const positionClass = state.mode === "floating" ? (config.appearance.position === "bottom-left" ? "sentix-pos-left" : "sentix-pos-right") : "";

  const windowNode = (
    <MediaConfigContext.Provider value={config.media}>
    <Window
      widget={widget}
      state={state}
      primaryColor={primaryColor}
      agentDescription={config.identity.description}
      showEndChatOnClose={config.features?.showEndChatOnClose !== false}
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
      <div class={`sentix-root ${themeClass}${animClass}`} style={rootStyle}>
        <div class="sentix-fullscreen-overlay">{windowNode}</div>
      </div>
    );
  }

  if (state.mode === "embedded") {
    return <div class={`sentix-root ${themeClass}${animClass} sentix-embedded`} style={rootStyle}>{windowNode}</div>;
  }

  return (
    <div class={`sentix-root ${themeClass}${animClass}`} style={rootStyle}>
      {state.windowOpen ? (
        <div class={`sentix-floating-window ${positionClass}`} style={{ transformOrigin: config.appearance.position === "bottom-left" ? "bottom left" : "bottom right" }}>{windowNode}</div>
      ) : (
        <Launcher primaryColor={primaryColor} position={config.appearance.position ?? "bottom-right"} chatIcon={config.appearance.chatIcon} t={makeTranslate(config.i18n?.strings)} onClick={() => widget.openWindow()} />
      )}
    </div>
  );
}
