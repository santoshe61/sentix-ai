/**
 * The widget's entire stylesheet, as a template string injected into `document.head` at runtime
 * (see `injectStyles` below) rather than a separate `.css` file. Deliberate: the widget ships as
 * one `<script src="CDN/.../sentix.js">` tag (the design doc → "# Usage") — a second
 * `<link rel="stylesheet">` the host page would have to remember to add defeats that "one script
 * tag" distribution model, and would silently break styling for anyone who copies only the
 * script tag from the docs.
 *
 * No Shadow DOM (a locked decision — see the design doc → "# Locked Decisions" and
 * `## Localization`'s "defer until a real brand asks" note) — every rule is scoped under
 * `.sentix-root` specifically so it can't leak onto the host page, and so the host page's own CSS
 * can still override anything this stylesheet doesn't expose as a per-instance inline style
 * (accent color, position — set from `SentixConfigOptions.appearance` in `App.tsx`, not here).
 *
 * Font: system font stack only, no Google Fonts `<link>` — avoids a second external network
 * request a self-hosted, privacy-conscious brand may not want their widget making on their
 * customers' behalf (see the design doc → "## CORS & origin security" for the same
 * "don't make requests the deployer didn't opt into" spirit).
 */
export const WIDGET_STYLES = `
/* The theme variables are declared inside :where(), which has no specificity of its own, so a host
   page overrides any of them with a plain '.sentix-root { --sentix-color-red: ...; }' (or
   '.sentix-root.sentix-dark { ... }' for dark mode only) whatever the order the stylesheets load in. */
:where(.sentix-root) {
  --sentix-bg: oklch(96% 0.008 75);
  --sentix-surface: oklch(99% 0.003 75);
  --sentix-surface-muted: oklch(94% 0.007 75);
  --sentix-text: oklch(23% 0.016 75);
  --sentix-text-muted: oklch(52% 0.02 75);
  --sentix-border: oklch(90% 0.008 75);
  --sentix-error: oklch(58% 0.19 27);
  /* Rich text: the colours of [text]{.red|.green|.blue}, muted text, badges, heading sizes, hints. */
  --sentix-color-muted: var(--sentix-text-muted);
  --sentix-color-red: oklch(55% 0.2 27);
  --sentix-color-green: oklch(50% 0.15 150);
  --sentix-color-blue: oklch(52% 0.17 255);
  --sentix-badge-bg: color-mix(in oklch, currentColor 14%, transparent);
  --sentix-badge-radius: 999px;
  --sentix-h1-size: 1.35em;
  --sentix-h2-size: 1.2em;
  --sentix-h3-size: 1.05em;
  --sentix-hint-color: var(--sentix-text-muted);
  --sentix-hint-size: 10.5px;
}
.sentix-root {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.4;
}
:where(.sentix-root.sentix-dark) {
  --sentix-bg: oklch(22% 0.012 280);
  --sentix-surface: oklch(27% 0.014 280);
  --sentix-surface-muted: oklch(32% 0.016 280);
  --sentix-text: oklch(94% 0.006 280);
  --sentix-text-muted: oklch(72% 0.015 280);
  --sentix-border: oklch(38% 0.018 280);
  --sentix-error: oklch(70% 0.17 27);
  --sentix-color-red: oklch(72% 0.17 27);
  --sentix-color-green: oklch(75% 0.15 150);
  --sentix-color-blue: oklch(74% 0.14 255);
}
@media (prefers-color-scheme: dark) {
  :where(.sentix-root.sentix-auto) {
    --sentix-bg: oklch(22% 0.012 280);
    --sentix-surface: oklch(27% 0.014 280);
    --sentix-surface-muted: oklch(32% 0.016 280);
    --sentix-text: oklch(94% 0.006 280);
    --sentix-text-muted: oklch(72% 0.015 280);
    --sentix-border: oklch(38% 0.018 280);
    --sentix-error: oklch(70% 0.17 27);
    --sentix-color-red: oklch(72% 0.17 27);
    --sentix-color-green: oklch(75% 0.15 150);
    --sentix-color-blue: oklch(74% 0.14 255);
  }
}
.sentix-root, .sentix-root * { box-sizing: border-box; }
/* Deliberately no "color: inherit" here — every button below sets its own color (via a class
   or an inline style, e.g. a primaryColor background needs a matching light-on-dark text
   color). A blanket "color: inherit" on the element+class reset selector would out-specificity
   a single-class rule like .sentix-rating-submit (both effectively one class + one element vs one
   class — the reset's combined selector wins the tie by being an extra element-level match),
   silently leaving colored buttons with the surrounding dark text color instead of the white
   this stylesheet actually asks for. */
.sentix-root button { font: inherit; border: none; background: none; cursor: pointer; }
.sentix-root input, .sentix-root textarea { font: inherit; border: none; outline: none; color: inherit; background: transparent; }

/* Keyboard and pointer feedback. --sentix-primary is set inline on the root from appearance.primaryColor;
   the fallback keeps these rules working if a host removes it. */
.sentix-root button:focus-visible, .sentix-root a:focus-visible { outline: 2px solid var(--sentix-primary, #6D5EF5); outline-offset: 2px; }
.sentix-root textarea:focus-visible, .sentix-root input:focus-visible, .sentix-root select:focus-visible { outline: none; }

/* Launcher */
.sentix-launcher {
  position: fixed; bottom: 24px; z-index: 2147483000;
  width: 60px; height: 60px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 16px 32px -10px oklch(45% 0.18 280 / 0.45), 0 4px 10px -2px oklch(45% 0.18 280 / 0.3);
  transition: transform .1s ease;
}
.sentix-launcher-img { width: 30px; height: 30px; border-radius: 50%; object-fit: cover; }
.sentix-launcher:hover { transform: scale(1.05); }
.sentix-launcher:active { transform: scale(0.97); }

/* Floating window shell */
.sentix-floating-window { position: fixed; bottom: 24px; z-index: 2147483000; width: 400px; max-width: calc(100vw - 32px); height: 640px; max-height: calc(100vh - 48px); max-height: calc(100dvh - 48px); }
.sentix-floating-window.sentix-pos-right { right: 24px; }
.sentix-floating-window.sentix-pos-left { left: 24px; }
/* A small screen (a phone): use the whole width, with a small gap on both sides, so neither edge leaves the viewport. */
@media (max-width: 480px) {
  .sentix-floating-window.sentix-pos-right, .sentix-floating-window.sentix-pos-left { left: 12px; right: 12px; bottom: 12px; width: auto; max-width: none; max-height: calc(100vh - 24px); max-height: calc(100dvh - 24px); }
}
.sentix-embedded { width: 100%; height: 100%; min-height: 480px; }
.sentix-embedded .sentix-window { border-radius: 12px; border: 1px solid var(--sentix-border); }
.sentix-fullscreen-overlay { position: fixed; inset: 0; z-index: 2147483001; }
.sentix-fullscreen-overlay .sentix-window { height: 100%; border-radius: 0; }

.sentix-window {
  position: relative;
  width: 100%; height: 100%;
  border-radius: 18px; overflow: hidden;
  background: var(--sentix-surface); color: var(--sentix-text);
  box-shadow: 0 24px 48px -14px oklch(20% 0.02 280 / 0.3), 0 6px 16px -4px oklch(20% 0.02 280 / 0.16);
  display: flex; flex-direction: column;
}

/* Header */
.sentix-header { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--sentix-border); }
.sentix-header-avatar { width: 38px; height: 38px; border-radius: 50%; border: 1px solid var(--sentix-border); display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.sentix-header-text { flex: 1 1 auto; min-width: 0; }
.sentix-header-name { font-size: 14px; font-weight: 700; line-height: 1.2; }
.sentix-header-status { display: flex; align-items: center; gap: 5px; margin-top: 2px; font-size: 12px; color: var(--sentix-text-muted); }
.sentix-status-dot { width: 7px; height: 7px; border-radius: 50%; background: oklch(65% 0.15 150); display: inline-block; flex: 0 0 auto; }
.sentix-btn-ghost { display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 8px; color: var(--sentix-text-muted); flex: 0 0 auto; }
.sentix-btn-ghost { transition: background-color .12s ease, color .12s ease; }
.sentix-btn-ghost:hover { background: var(--sentix-surface-muted); color: var(--sentix-text); }

/* Message list */
/* min-height: 0 is load-bearing: a flex child with overflow-y: auto still grows to fit its
   content (flex items default to min-height: auto) unless explicitly told it's allowed to
   shrink below that — without this, long conversations grow .sentix-message-list past its parent's
   fixed height instead of scrolling internally, and "new agent message → jump to bottom" never
   has anything of its own to scroll. */
.sentix-message-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; padding: 16px; background: var(--sentix-bg); scroll-behavior: smooth; }
.sentix-item:empty { display: none; }
.sentix-row { display: flex; align-items: flex-end; gap: 8px; }
.sentix-row-end { justify-content: flex-end; }
.sentix-avatar { width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.sentix-bubble { position: relative; max-width: 76%; font-size: 13.5px; line-height: 1.45; padding: 10px 13px; white-space: pre-wrap; word-break: break-word; }
.sentix-bubble-agent { background: var(--sentix-surface-muted); color: var(--sentix-text); border-radius: 14px 14px 14px 4px; }
.sentix-bubble-user { color: white; border-radius: 14px 14px 4px 14px; }
/* The small tick on each bubble's bottom corner, pointing at the bot's icon (left) or at the visitor
   (right), so the bubble reads as coming from them. It copies the bubble's own background, which for
   a visitor bubble is the inline primaryColor. */
.sentix-bubble-agent::before, .sentix-bubble-user::before { content: ""; position: absolute; bottom: 0; width: 8px; height: 10px; background: inherit; }
.sentix-bubble-agent::before { left: -5px; clip-path: polygon(100% 0, 100% 100%, 0 100%); }
.sentix-bubble-user::before { right: -5px; clip-path: polygon(0 0, 0 100%, 100% 100%); }
/* Lightweight Markdown, parsed by format-message.ts and rendered by FormattedText.tsx — both
   the inline markers (bold/italic/strike/inline-code) and the block shapes an LLM's own
   Markdown output actually uses (headings, lists, GFM tables, fenced code, blockquotes, hr).
   Every block is a direct child of .sentix-bubble (FormattedText's outer Fragment adds no wrapper
   element), so the .sentix-bubble > * rule below is what controls the vertical rhythm between
   blocks — reset each element's own browser-default margin and space blocks apart uniformly
   instead. */
.sentix-bubble strong { font-weight: 700; }
.sentix-bubble em { font-style: italic; }
.sentix-bubble code { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; font-size: 12px; background: color-mix(in oklch, currentColor 12%, transparent); border-radius: 4px; padding: 1px 4px; }
.sentix-bubble > * { margin: 0 0 8px 0; }
.sentix-bubble > *:last-child { margin-bottom: 0; }
.sentix-md-p { margin: 0 0 8px 0; }
.sentix-md-heading { font-size: 1em; font-weight: 700; line-height: 1.3; }
.sentix-md-h1 { font-size: var(--sentix-h1-size); }
.sentix-md-h2 { font-size: var(--sentix-h2-size); }
.sentix-md-h3 { font-size: var(--sentix-h3-size); }
/* [text]{.class} spans. The badge comes first so a colour class after it wins: .badge.green is a green
   pill (green text on a green tint, because the tint is taken from the text colour). */
.sentix-md-badge { display: inline-block; padding: 0 .55em; border-radius: var(--sentix-badge-radius); background: var(--sentix-badge-bg); color: var(--sentix-badge-fg, inherit); font-size: .85em; font-weight: 600; line-height: 1.6; }
.sentix-md-muted { color: var(--sentix-color-muted); }
.sentix-md-red { color: var(--sentix-color-red); }
.sentix-md-green { color: var(--sentix-color-green); }
.sentix-md-blue { color: var(--sentix-color-blue); }
.sentix-md-heading:first-child { margin-top: 0; }
.sentix-md-list { padding-left: 1.3em; }
.sentix-md-list li { margin: 2px 0; }
/* Tables scroll horizontally inside the bubble's own max-width instead of squeezing every cell
   onto multiple wrapped lines (the actual bug this fixes — a wide GFM table rendered as raw
   pipe-and-dash text, before this existed). */
.sentix-md-table-wrap { overflow-x: auto; max-width: 100%; }
.sentix-md-table { border-collapse: collapse; font-size: 12.5px; }
/* Cells wrap normally (not nowrap) — the bubble is narrow (max 76% of a ~400px window), and a
   table with any real amount of cell text would otherwise force scrolling the entire row
   sideways just to read one cell; overflow-x: auto on the wrapper above still catches the case
   a table is genuinely too wide to fit even with wrapping (many columns). */
.sentix-md-table th, .sentix-md-table td { border: 1px solid var(--sentix-border); padding: 5px 8px; text-align: left; white-space: normal; word-break: break-word; max-width: 220px; }
.sentix-md-table th { font-weight: 700; background: color-mix(in oklch, currentColor 6%, transparent); }
/* white-space: pre (not the bubble's inherited pre-wrap) so indentation/alignment inside a code
   block survives; overflow-x: auto lets a long line scroll instead of wrapping and losing that
   same alignment. */
.sentix-md-code { overflow-x: auto; white-space: pre; background: color-mix(in oklch, currentColor 6%, transparent); border-radius: 8px; padding: 8px 10px; }
.sentix-md-code code { background: none; padding: 0; font-size: 12px; }
.sentix-md-quote { margin: 0 0 8px 0; padding-left: 10px; border-left: 3px solid var(--sentix-border); color: var(--sentix-text-muted); }
.sentix-md-hr { border: none; border-top: 1px solid var(--sentix-border); margin: 4px 0; }

.sentix-system-notice { display: flex; align-items: center; gap: 10px; margin: 4px 0; }
.sentix-divider { flex: 1; height: 1px; background: var(--sentix-border); }
.sentix-system-notice-text { font-size: 11.5px; color: var(--sentix-text-muted); white-space: nowrap; }

.sentix-status-row { position: relative; display: flex; align-items: center; gap: 7px; padding: 7px 12px; border-radius: 12px; background: var(--sentix-surface-muted); }
.sentix-status-label { font-size: 12.5px; font-style: italic; color: var(--sentix-text-muted); }
.sentix-status-dots { display: flex; gap: 3px; }
.sentix-status-dots span { width: 4px; height: 4px; border-radius: 50%; background: var(--sentix-text-muted); animation: sentix-pulse 1.2s infinite ease-in-out; }
.sentix-anim .sentix-status-dots span { animation: sentix-dot-bounce 1.1s infinite ease-in-out; }
.sentix-status-dots span:nth-child(2) { animation-delay: .15s; }
.sentix-status-dots span:nth-child(3) { animation-delay: .3s; }
@keyframes sentix-pulse { 0%, 80%, 100% { opacity: .3; } 40% { opacity: 1; } }
@keyframes sentix-dot-bounce { 0%, 80%, 100% { opacity: .35; transform: translateY(0); } 40% { opacity: 1; transform: translateY(-3px); } }

/* Motion. Everything below is under .sentix-anim, which App.tsx leaves off when
   appearance.animations is false; the media query at the end removes it for visitors who ask for
   reduced motion. A bubble slides in from its sender: bot messages from the icon on the left,
   the visitor's from the right. */
@keyframes sentix-in-left { from { opacity: 0; transform: translate(-10px, 6px) scale(.94); } to { opacity: 1; transform: none; } }
@keyframes sentix-in-right { from { opacity: 0; transform: translate(10px, 6px) scale(.94); } to { opacity: 1; transform: none; } }
@keyframes sentix-pop-open { from { opacity: 0; transform: translateY(14px) scale(.9); } to { opacity: 1; transform: none; } }
@keyframes sentix-launcher-in { from { opacity: 0; transform: scale(.6) rotate(-20deg); } to { opacity: 1; transform: none; } }
@keyframes sentix-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes sentix-fullscreen-in { from { opacity: 0; transform: scale(.96); } to { opacity: 1; transform: none; } }
.sentix-anim .sentix-row { transform-origin: left bottom; animation: sentix-in-left .26s cubic-bezier(.2,.8,.3,1) both; }
.sentix-anim .sentix-row-end { transform-origin: right bottom; animation-name: sentix-in-right; }
.sentix-anim .sentix-floating-window { animation: sentix-pop-open .24s cubic-bezier(.2,.8,.3,1) both; }
.sentix-anim .sentix-launcher { animation: sentix-launcher-in .26s cubic-bezier(.2,.8,.3,1) both; }
.sentix-anim .sentix-fullscreen-overlay .sentix-window { animation: sentix-fullscreen-in .22s ease-out both; }
.sentix-anim .sentix-confirm-overlay { animation: sentix-fade-in .15s ease-out both; }
.sentix-anim .sentix-rating { animation: sentix-in-left .26s cubic-bezier(.2,.8,.3,1) both; }
@media (prefers-reduced-motion: reduce) {
  .sentix-anim .sentix-row, .sentix-anim .sentix-floating-window, .sentix-anim .sentix-launcher, .sentix-anim .sentix-fullscreen-overlay .sentix-window,
  .sentix-anim .sentix-confirm-overlay, .sentix-anim .sentix-rating, .sentix-anim .sentix-status-dots span { animation: none; }
  .sentix-message-list { scroll-behavior: auto; }
}

/* UI block cards (text_input / options / attachment_request / download_artifact) */
.sentix-card { max-width: 76%; background: var(--sentix-surface); border: 1px solid var(--sentix-border); border-radius: 12px; padding: 10px 12px; }
.sentix-card-label { font-size: 11px; font-weight: 500; color: var(--sentix-text-muted); letter-spacing: .03em; margin-bottom: 7px; }
.sentix-card-hint { font-size: var(--sentix-hint-size); color: var(--sentix-hint-color); margin-top: 4px; }
/* A question's own hint sits right under its label, so it pulls the label's bottom margin back in. */
.sentix-card-hint-under { margin-top: -3px; margin-bottom: 8px; }
.sentix-bubble-hint { font-size: calc(var(--sentix-hint-size) + 1px); color: var(--sentix-hint-color); margin-top: 4px; }
.sentix-card-form { display: flex; align-items: center; gap: 8px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 6px 6px 6px 10px; }
.sentix-card-form-multiline { align-items: flex-end; }
.sentix-card-form, .sentix-form-control, .sentix-combo-box, .sentix-rating-feedback { border: 1px solid transparent; transition: border-color .15s ease, box-shadow .15s ease; }
.sentix-card-form:hover, .sentix-form-control:hover, .sentix-combo-box:hover, .sentix-rating-feedback:hover { border-color: color-mix(in oklch, var(--sentix-primary, #6D5EF5) 45%, transparent); }
.sentix-card-form:focus-within, .sentix-form-control:focus-within, .sentix-combo-box:focus-within, .sentix-rating-feedback:focus { border-color: var(--sentix-primary, #6D5EF5); box-shadow: 0 0 0 3px color-mix(in oklch, var(--sentix-primary, #6D5EF5) 20%, transparent); }
.sentix-card-input { flex: 1; font-size: 13px; color: var(--sentix-text); }
.sentix-card-select { flex: 1; min-width: 0; font-size: 13px; color: var(--sentix-text); background: transparent; border: 0; outline: none; text-overflow: ellipsis; cursor: pointer; }
.sentix-card-select:disabled { cursor: default; opacity: .8; }

/* Dropdown with search and/or several picks (display: "select" + searchable / multiple) */
.sentix-combo { position: relative; }
.sentix-combo-box { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 6px 8px; }
.sentix-combo-input { flex: 1; min-width: 70px; font-size: 13px; color: var(--sentix-text); background: transparent; border: 0; outline: none; }
.sentix-pill { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 2px 4px 2px 8px; border-radius: 999px; background: var(--sentix-surface); border: 1px solid var(--sentix-border); font-size: 12px; color: var(--sentix-text); }
.sentix-pill-remove { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--sentix-text-muted); }
.sentix-pill-remove:hover { background: var(--sentix-surface-muted); color: var(--sentix-text); }
.sentix-combo-list { position: absolute; z-index: 5; left: 0; right: 0; top: calc(100% + 4px); max-height: 180px; overflow-y: auto; margin: 0; padding: 4px; list-style: none; background: var(--sentix-surface); border: 1px solid var(--sentix-border); border-radius: 8px; box-shadow: 0 6px 18px rgba(0, 0, 0, .12); }
.sentix-combo-option { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 8px; border-radius: 6px; font-size: 12.5px; color: var(--sentix-text); cursor: pointer; }
.sentix-combo-option-active, .sentix-combo-option:hover { background: var(--sentix-surface-muted); }
.sentix-combo-option-selected { font-weight: 600; }
.sentix-combo-empty { padding: 8px; font-size: 12px; color: var(--sentix-text-muted); }
.sentix-link-text { display: inline-block; max-width: 76%; font-size: 12.5px; font-weight: 600; text-decoration: underline; }
.sentix-card-submit:disabled { opacity: .4; cursor: default; }
.sentix-card-textarea { resize: vertical; min-height: 54px; padding: 4px 0; }
.sentix-card-range { flex: 1; display: flex; align-items: center; gap: 10px; }
.sentix-card-range-input { flex: 1; accent-color: var(--sentix-text); }
.sentix-card-range-value { font-size: 12.5px; font-weight: 700; color: var(--sentix-text); min-width: 1.5em; text-align: right; }
.sentix-card-submit { width: 26px; height: 26px; border-radius: 50%; background: var(--sentix-surface); color: var(--sentix-text-muted); display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.sentix-card-submit:hover { color: var(--sentix-text); }
.sentix-card-answer { display: flex; align-items: center; gap: 8px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 8px 10px; font-size: 13px; }
.sentix-card-answer span { flex: 1; color: var(--sentix-text-muted); }
.sentix-card-footnote { margin-top: 6px; font-size: 10.5px; color: var(--sentix-text-muted); }

.sentix-card-options .sentix-options-list { display: flex; flex-direction: column; gap: 6px; }
.sentix-option {
  display: flex; align-items: center; gap: 9px; padding: 9px 12px; border-radius: 10px;
  background: var(--sentix-surface-muted); border: 1.5px solid transparent; color: var(--sentix-text);
  font-size: 12.5px; font-weight: 600; text-align: left;
  transition: background-color .12s ease, border-color .12s ease, transform .06s ease;
}
/* Hover / press / selected all get a visibly distinct treatment (issue: selection state wasn't
   legible before) — hover lightens, an active press gives tactile feedback, and .sentix-option-active
   (the actually-selected state, styled further via an inline primaryColor style in
   MessageItem.tsx) always wins visually over a mere hover since it's the more specific /
   later-applied combination of border + tinted background. */
.sentix-option:not(:disabled):hover { background: var(--sentix-border); }
.sentix-option:not(:disabled):active { transform: scale(0.98); }
.sentix-option:disabled { cursor: default; }
.sentix-option-active { font-weight: 700; }
.sentix-option-dimmed { opacity: .5; }
.sentix-option-mark { width: 16px; height: 16px; flex: 0 0 auto; display: flex; align-items: center; justify-content: center; border: 1.5px solid var(--sentix-border); }
.sentix-option-mark-box { border-radius: 4px; }
.sentix-option-mark-radio { border-radius: 50%; }
.sentix-option-mark-dot { width: 7px; height: 7px; border-radius: 50%; }
.sentix-option-label { flex: 1; }
/* Optional muted second line under an option's label (OptionsBlock option.description). */
.sentix-option-description { display: block; margin-top: 2px; font-size: 11px; font-weight: 400; color: var(--sentix-text-muted); }
/* link_button: a tappable offer that navigates; the background comes from primaryColor inline. */
.sentix-link-button { display: inline-block; max-width: 76%; padding: 9px 16px; border-radius: 10px; color: white; font-size: 12.5px; font-weight: 600; text-align: center; text-decoration: none; }
.sentix-link-button:hover { filter: brightness(1.05); }
.sentix-link-button:active { filter: brightness(0.95); }
/* media block: a picture or video with an optional caption. */
.sentix-media { margin: 0; display: flex; flex-direction: column; gap: 4px; max-width: min(300px, 100%); }
.sentix-media-open, .sentix-media-poster { display: block; position: relative; padding: 0; border: 0; background: transparent; cursor: pointer; border-radius: 10px; overflow: hidden; }
.sentix-media-img, .sentix-media-video, .sentix-media-frame { display: block; width: 100%; height: auto; max-height: 260px; object-fit: cover; border-radius: 10px; background: var(--sentix-surface-muted); }
.sentix-media-frame { height: 170px; border: 0; }
.sentix-media-poster-blank { display: block; width: 100%; height: 150px; background: var(--sentix-surface-muted); }
.sentix-media-play { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
.sentix-media-caption { font-size: 12px; color: var(--sentix-text-muted); }
.sentix-media-fallback { display: flex; flex-direction: column; gap: 4px; }
.sentix-lightbox { position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.8); padding: 16px; }
.sentix-lightbox-img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 6px; }
.sentix-lightbox-close { position: absolute; top: 12px; right: 12px; padding: 8px; border: 0; border-radius: 50%; background: rgba(255,255,255,.18); cursor: pointer; }
@media (prefers-reduced-motion: reduce) { .sentix-media-poster, .sentix-media-open { transition: none; } }
/* Retryable error bubble: the "try again" button sits under the message. */
.sentix-retry { display: block; margin-top: 8px; padding: 5px 12px; border: 1.5px solid; border-radius: 8px; background: transparent; font-size: 12px; font-weight: 600; }
.sentix-retry:hover { background: var(--sentix-surface); }
.sentix-card-submit-wide { margin-top: 8px; width: 100%; padding: 8px; border-radius: 8px; color: white; font-size: 12.5px; font-weight: 600; text-align: center; }
.sentix-card-submit-wide:hover { filter: brightness(1.05); }
.sentix-card-submit-wide:active { filter: brightness(0.95); }
.sentix-card-submit-wide:disabled { opacity: .4; cursor: default; filter: none; }

/* form block: several questions, one Submit */
.sentix-form { display: flex; flex-direction: column; gap: 10px; width: 280px; max-width: 100%; }
.sentix-form-field { display: flex; flex-direction: column; gap: 4px; }
.sentix-form-field-label { font-size: 12px; font-weight: 600; color: var(--sentix-text); }
.sentix-form-control { display: flex; align-items: center; background: var(--sentix-surface-muted); border-radius: 8px; padding: 7px 10px; }
.sentix-form-choices { display: flex; flex-direction: column; gap: 4px; }
.sentix-form-choice { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--sentix-text); cursor: pointer; }
.sentix-form-choice input { margin-top: 2px; accent-color: var(--sentix-text); }
.sentix-form-error { font-size: 11px; color: var(--sentix-error); }
.sentix-form-note { font-size: 12px; color: var(--sentix-text-muted); }
.sentix-form-answers { display: flex; flex-direction: column; gap: 4px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 8px 10px; font-size: 12.5px; color: var(--sentix-text); }
.sentix-form-answer-label { color: var(--sentix-text-muted); }

.sentix-download-card { display: flex; align-items: center; gap: 10px; text-decoration: none; color: inherit; }
.sentix-download-info { min-width: 0; }

/* Attachment picker (Phase 3: file selection + submit, no real upload transport yet — see
   MessageItem.tsx's AttachmentCard doc comment) */
.sentix-attachment-picker { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.sentix-attachment-choose { position: relative; display: inline-flex; align-items: center; padding: 7px 12px; border-radius: 8px; background: var(--sentix-surface-muted); font-size: 12.5px; font-weight: 600; color: var(--sentix-text); cursor: pointer; }
.sentix-attachment-choose:hover { background: var(--sentix-border); }
.sentix-attachment-input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.sentix-attachment-filenames { font-size: 12px; color: var(--sentix-text-muted); word-break: break-word; }
.sentix-attachment-error { font-size: 11px; color: var(--sentix-error); }
.sentix-attachment-thumbs { display: flex; flex-wrap: wrap; gap: 8px; width: 100%; }
.sentix-attachment-thumb { width: 64px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.sentix-attachment-thumb-img { width: 48px; height: 48px; border-radius: 8px; object-fit: cover; border: 1px solid var(--sentix-border); }
.sentix-attachment-thumb-badge { width: 48px; height: 48px; border-radius: 8px; background: var(--sentix-surface-muted); border: 1px solid var(--sentix-border); display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; color: var(--sentix-text-muted); }
.sentix-attachment-thumb-name { font-size: 9.5px; color: var(--sentix-text-muted); text-align: center; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sentix-attachment-thumb-image-wrap { position: relative; }
.sentix-attachment-thumb-remove { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 50%; background: oklch(45% 0.02 280); display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px oklch(20% 0.02 280 / 0.4); }
.sentix-attachment-thumb-remove:hover { background: oklch(35% 0.02 280); }

/* Split tel input (STD/country code + number, side by side) */
.sentix-card-tel { flex: 1; display: flex; gap: 6px; }
.sentix-card-tel-code { flex: 0 0 56px; text-align: center; }
.sentix-card-tel-number { flex: 1; }

/* Composer */
.sentix-composer-wrap { flex: 0 0 auto; border-top: 1px solid var(--sentix-border); background: var(--sentix-surface); }
/* align-items: flex-end (not center) — as the textarea below grows past one line, this keeps
   the send button pinned to the bottom of the row instead of drifting to its vertical center,
   the same anchoring WhatsApp's own multi-line compose bar uses. */
.sentix-composer { display: flex; align-items: flex-end; gap: 8px; padding: 12px 14px; }
.sentix-composer-input-wrap { flex: 1; display: flex; align-items: flex-end; background: var(--sentix-surface-muted); border: 1px solid transparent; border-radius: 20px; padding: 9px 14px; }
.sentix-composer-locked { border: 1px dashed var(--sentix-border); }
/* Hover and focus (click or Tab) both show on the input, which is the element that has no outline of its own. */
.sentix-composer-input-wrap { transition: border-color .15s ease, box-shadow .15s ease, background-color .15s ease; }
.sentix-composer-input-wrap:not(.sentix-composer-locked):hover { border-color: color-mix(in oklch, var(--sentix-primary, #6D5EF5) 45%, transparent); }
.sentix-composer-input-wrap:not(.sentix-composer-locked):focus-within { border-color: var(--sentix-primary, #6D5EF5); background: var(--sentix-surface); box-shadow: 0 0 0 3px color-mix(in oklch, var(--sentix-primary, #6D5EF5) 20%, transparent); }
.sentix-composer-input { width: 100%; font-size: 13px; }
.sentix-composer-input:disabled { color: var(--sentix-text-muted); }
/* Grows with content up to COMPOSER_MAX_VISIBLE_LINES (Composer.tsx sets an explicit pixel
   height per keystroke), then scrolls internally — resize: none because the auto-grow effect
   owns height, not the user dragging a resize handle; line-height must stay in sync with
   Composer.tsx's COMPOSER_LINE_HEIGHT_PX constant. */
.sentix-composer-textarea { display: block; resize: none; overflow-y: hidden; line-height: 20px; padding: 0; }
.sentix-composer-send { width: 36px; height: 36px; border-radius: 50%; background: var(--sentix-surface-muted); display: flex; align-items: center; justify-content: center; flex: 0 0 auto; color: var(--sentix-text-muted); }
.sentix-composer-send:not(:disabled):hover { filter: brightness(1.05); }
.sentix-composer-send:disabled { opacity: .5; cursor: default; }
.sentix-composer-token-counter { flex: 0 0 auto; font-size: 11px; color: var(--sentix-text-muted); padding-left: 8px; white-space: nowrap; }
.sentix-composer-token-counter-over { color: var(--sentix-error, #d64545); }

/* Rating */
.sentix-rating { flex: 0 0 auto; padding: 14px; border-top: 1px solid var(--sentix-border); background: var(--sentix-surface); display: flex; flex-direction: column; gap: 10px; align-items: center; }
.sentix-rating-prompt { font-size: 13px; font-weight: 600; }
.sentix-rating-stars { display: flex; gap: 4px; }
.sentix-star-btn { padding: 2px; }
.sentix-rating-form { width: 100%; display: flex; gap: 8px; }
.sentix-rating-feedback { flex: 1; background: var(--sentix-surface-muted); border-radius: 8px; padding: 8px 10px; font-size: 12.5px; }
.sentix-rating-submit { padding: 8px 16px; border-radius: 8px; color: white; font-size: 12.5px; font-weight: 600; }
.sentix-rating-submit:hover { filter: brightness(1.05); }
.sentix-rating-done { font-size: 13px; color: var(--sentix-text-muted); text-align: center; }

/* End-chat confirm/warning overlay (issue: ending a chat had no confirmation before) */
.sentix-confirm-overlay { position: absolute; inset: 0; background: oklch(20% 0.02 280 / 0.4); display: flex; align-items: center; justify-content: center; padding: 20px; z-index: 1; }
.sentix-confirm-card { width: 100%; max-width: 300px; background: var(--sentix-surface); color: var(--sentix-text); border-radius: 14px; padding: 18px; box-shadow: 0 12px 32px -8px oklch(20% 0.02 280 / 0.35); }
.sentix-confirm-message { font-size: 13px; line-height: 1.5; text-align: center; }
.sentix-confirm-actions { margin-top: 14px; display: flex; gap: 8px; }
.sentix-confirm-cancel { flex: 1; padding: 9px; border-radius: 8px; background: var(--sentix-surface-muted); color: var(--sentix-text); font-size: 12.5px; font-weight: 600; }
.sentix-confirm-cancel:hover { background: var(--sentix-border); }
.sentix-confirm-end { flex: 1; padding: 9px; border-radius: 8px; color: white; font-size: 12.5px; font-weight: 600; }
.sentix-confirm-end:hover { filter: brightness(1.05); }
`;

/** Idempotent — safe to call once per widget instance even when several instances share a page,
 *  guarded by a fixed element id so the stylesheet is only ever injected once. */
export function injectStyles(): void {
   if (document.getElementById("sentix-widget-styles")) return;
   const style = document.createElement("style");
   style.id = "sentix-widget-styles";
   style.textContent = WIDGET_STYLES;
   document.head.appendChild(style);
}
