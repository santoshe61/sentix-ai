/**
 * The widget's own interface copy (button titles, placeholders, prompts) and the lookup that lets a
 * host override any of it through `i18n.strings`. Texts that belong to a single card (location,
 * form, media) keep their defaults next to that card; this file holds the chrome around them.
 */

/** Every overridable chrome string with its English default. `{name}` / `{n}` are placeholders. */
export const DEFAULT_STRINGS = {
  composerPlaceholder: "Type a message...",
  composerWaiting: "Waiting for {name}'s reply…",
  formPendingPlaceholder: "Please respond using the form above",
  sendLabel: "Send message",
  typingLabel: "Typing",
  sendTooLong: "Message is too long",
  launcherLabel: "Open chat",
  closeLabel: "Close",
  maximizeLabel: "Enter fullscreen",
  restoreLabel: "Exit fullscreen",
  statusDefault: "AI Assistant",
  endChatWarning: "End this conversation? You won't be able to continue it after this.",
  closePromptMessage: "Hide the chat window, or end this conversation?",
  hidePopup: "Hide popup",
  endChat: "End chat",
  keepChatting: "Keep chatting",
  ratingPrompt: "How was this conversation?",
  ratingThanks: "Thanks for the feedback!",
  ratingFeedbackPlaceholder: "Anything else to add? (optional)",
  ratingSubmit: "Submit",
  ratingStar: "{n} star",
  ratingStars: "{n} stars",
} as const;

/** A key of {@link DEFAULT_STRINGS}. */
export type StringKey = keyof typeof DEFAULT_STRINGS;

/** Looks up one chrome string. */
export type Translate = (key: StringKey, vars?: Record<string, string | number>) => string;

/**
 * Builds the lookup for one widget instance.
 * @param overrides - `i18n.strings` from the config; a key set there (even to `""`) wins.
 * @returns A function returning the override or the English default, with `{placeholders}` from
 *   `vars` filled in.
 */
export function makeTranslate(overrides?: Record<string, string>): Translate {
  return (key, vars) => {
    const raw = overrides?.[key] ?? DEFAULT_STRINGS[key];
    if (!vars) return raw;
    // Unknown placeholders are left as written rather than becoming "undefined".
    return raw.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
  };
}

/**
 * Turns a configured picture into something an `<img src>` can show. An inline `<svg>` string
 * becomes a `data:` URI: loaded as an image it can never run a script, unlike markup injected into
 * the page. Anything else (a URL, a relative path, a `data:` URI) is used as given.
 * @param source - `identity.avatar` or `appearance.chatIcon`.
 * @returns The `src` to use, or `undefined` when nothing usable was configured.
 */
export function toImageSrc(source: string | undefined): string | undefined {
  const trimmed = source?.trim();
  if (!trimmed) return undefined;
  if (/^(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(trimmed)) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`;
  }
  return trimmed;
}
