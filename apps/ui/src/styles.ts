/**
 * The widget's entire stylesheet, as a template string injected into `document.head` at runtime
 * (see `injectStyles` below) rather than a separate `.css` file. Deliberate: the widget ships as
 * one `<script src="CDN/.../chatbot.js">` tag (the design doc → "# Usage") — a second
 * `<link rel="stylesheet">` the host page would have to remember to add defeats that "one script
 * tag" distribution model, and would silently break styling for anyone who copies only the
 * script tag from the docs.
 *
 * No Shadow DOM (a locked decision — see the design doc → "# Locked Decisions" and
 * `## Localization`'s "defer until a real brand asks" note) — every rule is scoped under
 * `.cb-root` specifically so it can't leak onto the host page, and so the host page's own CSS
 * can still override anything this stylesheet doesn't expose as a per-instance inline style
 * (accent color, position — set from `ChatbotConfigOptions.appearance` in `App.tsx`, not here).
 *
 * Font: system font stack only, no Google Fonts `<link>` — avoids a second external network
 * request a self-hosted, privacy-conscious brand may not want their widget making on their
 * customers' behalf (see the design doc → "## CORS & origin security" for the same
 * "don't make requests the deployer didn't opt into" spirit).
 */
export const WIDGET_STYLES = `
/* The theme variables are declared inside :where(), which has no specificity of its own, so a host
   page overrides any of them with a plain '.cb-root { --sentix-color-red: ...; }' (or
   '.cb-root.cb-dark { ... }' for dark mode only) whatever the order the stylesheets load in. */
:where(.cb-root) {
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
.cb-root {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.4;
}
:where(.cb-root.cb-dark) {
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
  :where(.cb-root.cb-auto) {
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
.cb-root, .cb-root * { box-sizing: border-box; }
/* Deliberately no "color: inherit" here — every button below sets its own color (via a class
   or an inline style, e.g. a primaryColor background needs a matching light-on-dark text
   color). A blanket "color: inherit" on the element+class reset selector would out-specificity
   a single-class rule like .cb-rating-submit (both effectively one class + one element vs one
   class — the reset's combined selector wins the tie by being an extra element-level match),
   silently leaving colored buttons with the surrounding dark text color instead of the white
   this stylesheet actually asks for. */
.cb-root button { font: inherit; border: none; background: none; cursor: pointer; }
.cb-root input, .cb-root textarea { font: inherit; border: none; outline: none; color: inherit; background: transparent; }

/* Launcher */
.cb-launcher {
  position: fixed; bottom: 24px; z-index: 2147483000;
  width: 60px; height: 60px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  box-shadow: 0 16px 32px -10px oklch(45% 0.18 280 / 0.45), 0 4px 10px -2px oklch(45% 0.18 280 / 0.3);
  transition: transform .1s ease;
}
.cb-launcher:hover { transform: scale(1.05); }
.cb-launcher:active { transform: scale(0.97); }

/* Floating window shell */
.cb-floating-window { position: fixed; bottom: 24px; z-index: 2147483000; width: 400px; height: 640px; max-height: calc(100vh - 48px); }
.cb-floating-window.cb-pos-right { right: 24px; }
.cb-floating-window.cb-pos-left { left: 24px; }
.cb-embedded { width: 100%; height: 100%; min-height: 480px; }
.cb-embedded .cb-window { border-radius: 12px; border: 1px solid var(--sentix-border); }
.cb-fullscreen-overlay { position: fixed; inset: 0; z-index: 2147483001; }
.cb-fullscreen-overlay .cb-window { height: 100%; border-radius: 0; }

.cb-window {
  position: relative;
  width: 100%; height: 100%;
  border-radius: 18px; overflow: hidden;
  background: var(--sentix-surface); color: var(--sentix-text);
  box-shadow: 0 24px 48px -14px oklch(20% 0.02 280 / 0.3), 0 6px 16px -4px oklch(20% 0.02 280 / 0.16);
  display: flex; flex-direction: column;
}

/* Header */
.cb-header { flex: 0 0 auto; display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--sentix-border); }
.cb-header-avatar { width: 38px; height: 38px; border-radius: 50%; border: 1px solid var(--sentix-border); display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.cb-header-text { flex: 1 1 auto; min-width: 0; }
.cb-header-name { font-size: 14px; font-weight: 700; line-height: 1.2; }
.cb-header-status { display: flex; align-items: center; gap: 5px; margin-top: 2px; font-size: 12px; color: var(--sentix-text-muted); }
.cb-status-dot { width: 7px; height: 7px; border-radius: 50%; background: oklch(65% 0.15 150); display: inline-block; flex: 0 0 auto; }
.cb-btn-ghost { display: flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: 8px; color: var(--sentix-text-muted); flex: 0 0 auto; }
.cb-btn-ghost:hover { background: var(--sentix-surface-muted); }

/* Message list */
/* min-height: 0 is load-bearing: a flex child with overflow-y: auto still grows to fit its
   content (flex items default to min-height: auto) unless explicitly told it's allowed to
   shrink below that — without this, long conversations grow .cb-message-list past its parent's
   fixed height instead of scrolling internally, and "new agent message → jump to bottom" never
   has anything of its own to scroll. */
.cb-message-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 14px; padding: 16px; background: var(--sentix-bg); scroll-behavior: smooth; }
.cb-item:empty { display: none; }
.cb-row { display: flex; align-items: flex-end; gap: 8px; }
.cb-row-end { justify-content: flex-end; }
.cb-avatar { width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.cb-bubble { max-width: 76%; font-size: 13.5px; line-height: 1.45; padding: 10px 13px; white-space: pre-wrap; word-break: break-word; }
.cb-bubble-agent { background: var(--sentix-surface-muted); color: var(--sentix-text); border-radius: 14px 14px 14px 4px; }
.cb-bubble-user { color: white; border-radius: 14px 14px 4px 14px; }
/* Lightweight Markdown, parsed by format-message.ts and rendered by FormattedText.tsx — both
   the inline markers (bold/italic/strike/inline-code) and the block shapes an LLM's own
   Markdown output actually uses (headings, lists, GFM tables, fenced code, blockquotes, hr).
   Every block is a direct child of .cb-bubble (FormattedText's outer Fragment adds no wrapper
   element), so the .cb-bubble > * rule below is what controls the vertical rhythm between
   blocks — reset each element's own browser-default margin and space blocks apart uniformly
   instead. */
.cb-bubble strong { font-weight: 700; }
.cb-bubble em { font-style: italic; }
.cb-bubble code { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; font-size: 12px; background: color-mix(in oklch, currentColor 12%, transparent); border-radius: 4px; padding: 1px 4px; }
.cb-bubble > * { margin: 0 0 8px 0; }
.cb-bubble > *:last-child { margin-bottom: 0; }
.cb-md-p { margin: 0 0 8px 0; }
.cb-md-heading { font-size: 1em; font-weight: 700; line-height: 1.3; }
.cb-md-h1 { font-size: var(--sentix-h1-size); }
.cb-md-h2 { font-size: var(--sentix-h2-size); }
.cb-md-h3 { font-size: var(--sentix-h3-size); }
/* [text]{.class} spans. The badge comes first so a colour class after it wins: .badge.green is a green
   pill (green text on a green tint, because the tint is taken from the text colour). */
.cb-md-badge { display: inline-block; padding: 0 .55em; border-radius: var(--sentix-badge-radius); background: var(--sentix-badge-bg); color: var(--sentix-badge-fg, inherit); font-size: .85em; font-weight: 600; line-height: 1.6; }
.cb-md-muted { color: var(--sentix-color-muted); }
.cb-md-red { color: var(--sentix-color-red); }
.cb-md-green { color: var(--sentix-color-green); }
.cb-md-blue { color: var(--sentix-color-blue); }
.cb-md-heading:first-child { margin-top: 0; }
.cb-md-list { padding-left: 1.3em; }
.cb-md-list li { margin: 2px 0; }
/* Tables scroll horizontally inside the bubble's own max-width instead of squeezing every cell
   onto multiple wrapped lines (the actual bug this fixes — a wide GFM table rendered as raw
   pipe-and-dash text, before this existed). */
.cb-md-table-wrap { overflow-x: auto; max-width: 100%; }
.cb-md-table { border-collapse: collapse; font-size: 12.5px; }
/* Cells wrap normally (not nowrap) — the bubble is narrow (max 76% of a ~400px window), and a
   table with any real amount of cell text would otherwise force scrolling the entire row
   sideways just to read one cell; overflow-x: auto on the wrapper above still catches the case
   a table is genuinely too wide to fit even with wrapping (many columns). */
.cb-md-table th, .cb-md-table td { border: 1px solid var(--sentix-border); padding: 5px 8px; text-align: left; white-space: normal; word-break: break-word; max-width: 220px; }
.cb-md-table th { font-weight: 700; background: color-mix(in oklch, currentColor 6%, transparent); }
/* white-space: pre (not the bubble's inherited pre-wrap) so indentation/alignment inside a code
   block survives; overflow-x: auto lets a long line scroll instead of wrapping and losing that
   same alignment. */
.cb-md-code { overflow-x: auto; white-space: pre; background: color-mix(in oklch, currentColor 6%, transparent); border-radius: 8px; padding: 8px 10px; }
.cb-md-code code { background: none; padding: 0; font-size: 12px; }
.cb-md-quote { margin: 0 0 8px 0; padding-left: 10px; border-left: 3px solid var(--sentix-border); color: var(--sentix-text-muted); }
.cb-md-hr { border: none; border-top: 1px solid var(--sentix-border); margin: 4px 0; }

.cb-system-notice { display: flex; align-items: center; gap: 10px; margin: 4px 0; }
.cb-divider { flex: 1; height: 1px; background: var(--sentix-border); }
.cb-system-notice-text { font-size: 11.5px; color: var(--sentix-text-muted); white-space: nowrap; }

.cb-status-row { display: flex; align-items: center; gap: 7px; padding: 7px 12px; border-radius: 12px; background: var(--sentix-surface-muted); }
.cb-status-label { font-size: 12.5px; font-style: italic; color: var(--sentix-text-muted); }
.cb-status-dots { display: flex; gap: 3px; }
.cb-status-dots span { width: 4px; height: 4px; border-radius: 50%; background: var(--sentix-text-muted); animation: cb-pulse 1.2s infinite ease-in-out; }
.cb-status-dots span:nth-child(2) { animation-delay: .15s; }
.cb-status-dots span:nth-child(3) { animation-delay: .3s; }
@keyframes cb-pulse { 0%, 80%, 100% { opacity: .3; } 40% { opacity: 1; } }

/* UI block cards (text_input / options / attachment_request / download_artifact) */
.cb-card { max-width: 76%; background: var(--sentix-surface); border: 1px solid var(--sentix-border); border-radius: 12px; padding: 10px 12px; }
.cb-card-label { font-size: 11px; font-weight: 500; color: var(--sentix-text-muted); letter-spacing: .03em; margin-bottom: 7px; }
.cb-card-hint { font-size: var(--sentix-hint-size); color: var(--sentix-hint-color); margin-top: 4px; }
/* A question's own hint sits right under its label, so it pulls the label's bottom margin back in. */
.cb-card-hint-under { margin-top: -3px; margin-bottom: 8px; }
.cb-bubble-hint { font-size: calc(var(--sentix-hint-size) + 1px); color: var(--sentix-hint-color); margin-top: 4px; }
.cb-card-form { display: flex; align-items: center; gap: 8px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 6px 6px 6px 10px; }
.cb-card-form-multiline { align-items: flex-end; }
.cb-card-input { flex: 1; font-size: 13px; color: var(--sentix-text); }
.cb-card-select { flex: 1; min-width: 0; font-size: 13px; color: var(--sentix-text); background: transparent; border: 0; outline: none; text-overflow: ellipsis; cursor: pointer; }
.cb-card-select:disabled { cursor: default; opacity: .8; }

/* Dropdown with search and/or several picks (display: "select" + searchable / multiple) */
.cb-combo { position: relative; }
.cb-combo-box { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 6px 8px; }
.cb-combo-input { flex: 1; min-width: 70px; font-size: 13px; color: var(--sentix-text); background: transparent; border: 0; outline: none; }
.cb-pill { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 2px 4px 2px 8px; border-radius: 999px; background: var(--sentix-surface); border: 1px solid var(--sentix-border); font-size: 12px; color: var(--sentix-text); }
.cb-pill-remove { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; color: var(--sentix-text-muted); }
.cb-pill-remove:hover { background: var(--sentix-surface-muted); color: var(--sentix-text); }
.cb-combo-list { position: absolute; z-index: 5; left: 0; right: 0; top: calc(100% + 4px); max-height: 180px; overflow-y: auto; margin: 0; padding: 4px; list-style: none; background: var(--sentix-surface); border: 1px solid var(--sentix-border); border-radius: 8px; box-shadow: 0 6px 18px rgba(0, 0, 0, .12); }
.cb-combo-option { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 8px; border-radius: 6px; font-size: 12.5px; color: var(--sentix-text); cursor: pointer; }
.cb-combo-option-active, .cb-combo-option:hover { background: var(--sentix-surface-muted); }
.cb-combo-option-selected { font-weight: 600; }
.cb-combo-empty { padding: 8px; font-size: 12px; color: var(--sentix-text-muted); }
.cb-link-text { display: inline-block; max-width: 76%; font-size: 12.5px; font-weight: 600; text-decoration: underline; }
.cb-card-submit:disabled { opacity: .4; cursor: default; }
.cb-card-textarea { resize: vertical; min-height: 54px; padding: 4px 0; }
.cb-card-range { flex: 1; display: flex; align-items: center; gap: 10px; }
.cb-card-range-input { flex: 1; accent-color: var(--sentix-text); }
.cb-card-range-value { font-size: 12.5px; font-weight: 700; color: var(--sentix-text); min-width: 1.5em; text-align: right; }
.cb-card-submit { width: 26px; height: 26px; border-radius: 50%; background: var(--sentix-surface); color: var(--sentix-text-muted); display: flex; align-items: center; justify-content: center; flex: 0 0 auto; }
.cb-card-submit:hover { color: var(--sentix-text); }
.cb-card-answer { display: flex; align-items: center; gap: 8px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 8px 10px; font-size: 13px; }
.cb-card-answer span { flex: 1; color: var(--sentix-text-muted); }
.cb-card-footnote { margin-top: 6px; font-size: 10.5px; color: var(--sentix-text-muted); }

.cb-card-options .cb-options-list { display: flex; flex-direction: column; gap: 6px; }
.cb-option {
  display: flex; align-items: center; gap: 9px; padding: 9px 12px; border-radius: 10px;
  background: var(--sentix-surface-muted); border: 1.5px solid transparent; color: var(--sentix-text);
  font-size: 12.5px; font-weight: 600; text-align: left;
  transition: background-color .12s ease, border-color .12s ease, transform .06s ease;
}
/* Hover / press / selected all get a visibly distinct treatment (issue: selection state wasn't
   legible before) — hover lightens, an active press gives tactile feedback, and .cb-option-active
   (the actually-selected state, styled further via an inline primaryColor style in
   MessageItem.tsx) always wins visually over a mere hover since it's the more specific /
   later-applied combination of border + tinted background. */
.cb-option:not(:disabled):hover { background: var(--sentix-border); }
.cb-option:not(:disabled):active { transform: scale(0.98); }
.cb-option:disabled { cursor: default; }
.cb-option-active { font-weight: 700; }
.cb-option-dimmed { opacity: .5; }
.cb-option-mark { width: 16px; height: 16px; flex: 0 0 auto; display: flex; align-items: center; justify-content: center; border: 1.5px solid var(--sentix-border); }
.cb-option-mark-box { border-radius: 4px; }
.cb-option-mark-radio { border-radius: 50%; }
.cb-option-mark-dot { width: 7px; height: 7px; border-radius: 50%; }
.cb-option-label { flex: 1; }
/* Optional muted second line under an option's label (OptionsBlock option.description). */
.cb-option-description { display: block; margin-top: 2px; font-size: 11px; font-weight: 400; color: var(--sentix-text-muted); }
/* link_button: a tappable offer that navigates; the background comes from primaryColor inline. */
.cb-link-button { display: inline-block; max-width: 76%; padding: 9px 16px; border-radius: 10px; color: white; font-size: 12.5px; font-weight: 600; text-align: center; text-decoration: none; }
.cb-link-button:hover { filter: brightness(1.05); }
.cb-link-button:active { filter: brightness(0.95); }
/* Retryable error bubble: the "try again" button sits under the message. */
.cb-retry { display: block; margin-top: 8px; padding: 5px 12px; border: 1.5px solid; border-radius: 8px; background: transparent; font-size: 12px; font-weight: 600; }
.cb-retry:hover { background: var(--sentix-surface); }
.cb-card-submit-wide { margin-top: 8px; width: 100%; padding: 8px; border-radius: 8px; color: white; font-size: 12.5px; font-weight: 600; text-align: center; }
.cb-card-submit-wide:hover { filter: brightness(1.05); }
.cb-card-submit-wide:active { filter: brightness(0.95); }
.cb-card-submit-wide:disabled { opacity: .4; cursor: default; filter: none; }

/* form block: several questions, one Submit */
.cb-form { display: flex; flex-direction: column; gap: 10px; width: 280px; max-width: 100%; }
.cb-form-field { display: flex; flex-direction: column; gap: 4px; }
.cb-form-field-label { font-size: 12px; font-weight: 600; color: var(--sentix-text); }
.cb-form-control { display: flex; align-items: center; background: var(--sentix-surface-muted); border-radius: 8px; padding: 7px 10px; }
.cb-form-choices { display: flex; flex-direction: column; gap: 4px; }
.cb-form-choice { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--sentix-text); cursor: pointer; }
.cb-form-choice input { margin-top: 2px; accent-color: var(--sentix-text); }
.cb-form-error { font-size: 11px; color: var(--sentix-error); }
.cb-form-note { font-size: 12px; color: var(--sentix-text-muted); }
.cb-form-answers { display: flex; flex-direction: column; gap: 4px; background: var(--sentix-surface-muted); border-radius: 8px; padding: 8px 10px; font-size: 12.5px; color: var(--sentix-text); }
.cb-form-answer-label { color: var(--sentix-text-muted); }

.cb-download-card { display: flex; align-items: center; gap: 10px; text-decoration: none; color: inherit; }
.cb-download-info { min-width: 0; }

/* Attachment picker (Phase 3: file selection + submit, no real upload transport yet — see
   MessageItem.tsx's AttachmentCard doc comment) */
.cb-attachment-picker { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.cb-attachment-choose { position: relative; display: inline-flex; align-items: center; padding: 7px 12px; border-radius: 8px; background: var(--sentix-surface-muted); font-size: 12.5px; font-weight: 600; color: var(--sentix-text); cursor: pointer; }
.cb-attachment-choose:hover { background: var(--sentix-border); }
.cb-attachment-input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.cb-attachment-filenames { font-size: 12px; color: var(--sentix-text-muted); word-break: break-word; }
.cb-attachment-error { font-size: 11px; color: var(--sentix-error); }
.cb-attachment-thumbs { display: flex; flex-wrap: wrap; gap: 8px; width: 100%; }
.cb-attachment-thumb { width: 64px; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.cb-attachment-thumb-img { width: 48px; height: 48px; border-radius: 8px; object-fit: cover; border: 1px solid var(--sentix-border); }
.cb-attachment-thumb-badge { width: 48px; height: 48px; border-radius: 8px; background: var(--sentix-surface-muted); border: 1px solid var(--sentix-border); display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: 700; color: var(--sentix-text-muted); }
.cb-attachment-thumb-name { font-size: 9.5px; color: var(--sentix-text-muted); text-align: center; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cb-attachment-thumb-image-wrap { position: relative; }
.cb-attachment-thumb-remove { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 50%; background: oklch(45% 0.02 280); display: flex; align-items: center; justify-content: center; box-shadow: 0 1px 3px oklch(20% 0.02 280 / 0.4); }
.cb-attachment-thumb-remove:hover { background: oklch(35% 0.02 280); }

/* Split tel input (STD/country code + number, side by side) */
.cb-card-tel { flex: 1; display: flex; gap: 6px; }
.cb-card-tel-code { flex: 0 0 56px; text-align: center; }
.cb-card-tel-number { flex: 1; }

/* Composer */
.cb-composer-wrap { flex: 0 0 auto; border-top: 1px solid var(--sentix-border); background: var(--sentix-surface); }
/* align-items: flex-end (not center) — as the textarea below grows past one line, this keeps
   the send button pinned to the bottom of the row instead of drifting to its vertical center,
   the same anchoring WhatsApp's own multi-line compose bar uses. */
.cb-composer { display: flex; align-items: flex-end; gap: 8px; padding: 12px 14px; }
.cb-composer-input-wrap { flex: 1; display: flex; align-items: flex-end; background: var(--sentix-surface-muted); border: 1px solid transparent; border-radius: 20px; padding: 9px 14px; }
.cb-composer-locked { border: 1px dashed var(--sentix-border); }
.cb-composer-input { width: 100%; font-size: 13px; }
.cb-composer-input:disabled { color: var(--sentix-text-muted); }
/* Grows with content up to COMPOSER_MAX_VISIBLE_LINES (Composer.tsx sets an explicit pixel
   height per keystroke), then scrolls internally — resize: none because the auto-grow effect
   owns height, not the user dragging a resize handle; line-height must stay in sync with
   Composer.tsx's COMPOSER_LINE_HEIGHT_PX constant. */
.cb-composer-textarea { display: block; resize: none; overflow-y: hidden; line-height: 20px; padding: 0; }
.cb-composer-send { width: 36px; height: 36px; border-radius: 50%; background: var(--sentix-surface-muted); display: flex; align-items: center; justify-content: center; flex: 0 0 auto; color: var(--sentix-text-muted); }
.cb-composer-send:not(:disabled):hover { filter: brightness(1.05); }
.cb-composer-send:disabled { opacity: .5; cursor: default; }
.cb-composer-token-counter { flex: 0 0 auto; font-size: 11px; color: var(--sentix-text-muted); padding-left: 8px; white-space: nowrap; }
.cb-composer-token-counter-over { color: var(--sentix-error, #d64545); }

/* Rating */
.cb-rating { flex: 0 0 auto; padding: 14px; border-top: 1px solid var(--sentix-border); background: var(--sentix-surface); display: flex; flex-direction: column; gap: 10px; align-items: center; }
.cb-rating-prompt { font-size: 13px; font-weight: 600; }
.cb-rating-stars { display: flex; gap: 4px; }
.cb-star-btn { padding: 2px; }
.cb-rating-form { width: 100%; display: flex; gap: 8px; }
.cb-rating-feedback { flex: 1; background: var(--sentix-surface-muted); border-radius: 8px; padding: 8px 10px; font-size: 12.5px; }
.cb-rating-submit { padding: 8px 16px; border-radius: 8px; color: white; font-size: 12.5px; font-weight: 600; }
.cb-rating-submit:hover { filter: brightness(1.05); }
.cb-rating-done { font-size: 13px; color: var(--sentix-text-muted); text-align: center; }

/* End-chat confirm/warning overlay (issue: ending a chat had no confirmation before) */
.cb-confirm-overlay { position: absolute; inset: 0; background: oklch(20% 0.02 280 / 0.4); display: flex; align-items: center; justify-content: center; padding: 20px; z-index: 1; }
.cb-confirm-card { width: 100%; max-width: 300px; background: var(--sentix-surface); color: var(--sentix-text); border-radius: 14px; padding: 18px; box-shadow: 0 12px 32px -8px oklch(20% 0.02 280 / 0.35); }
.cb-confirm-message { font-size: 13px; line-height: 1.5; text-align: center; }
.cb-confirm-actions { margin-top: 14px; display: flex; gap: 8px; }
.cb-confirm-cancel { flex: 1; padding: 9px; border-radius: 8px; background: var(--sentix-surface-muted); color: var(--sentix-text); font-size: 12.5px; font-weight: 600; }
.cb-confirm-cancel:hover { background: var(--sentix-border); }
.cb-confirm-end { flex: 1; padding: 9px; border-radius: 8px; color: white; font-size: 12.5px; font-weight: 600; }
.cb-confirm-end:hover { filter: brightness(1.05); }
`;

/** Idempotent — safe to call once per widget instance even when several instances share a page,
 *  guarded by a fixed element id so the stylesheet is only ever injected once. */
export function injectStyles(): void {
   if (document.getElementById("chatbot-widget-styles")) return;
   const style = document.createElement("style");
   style.id = "chatbot-widget-styles";
   style.textContent = WIDGET_STYLES;
   document.head.appendChild(style);
}
