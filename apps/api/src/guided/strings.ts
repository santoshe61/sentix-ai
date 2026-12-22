import type { GuidedStrings } from "@sentix-ai/types";

/**
 * English defaults for every string the guided engine writes itself. Flow text (node text,
 * option labels) is authored by the consumer and never passes through here. Every key can be
 * overridden through `GuidedServerConfig.strings`; there are deliberately no translation
 * catalogs yet (see the guided-mode design doc section 2), only this single override point.
 */
export const DEFAULT_GUIDED_STRINGS: GuidedStrings = {
  unmatched: "Sorry, I couldn't get that. Please pick one of the options.",
  disambiguate: "I found a few things that could match. Which one did you mean?",
  suggest: "I'm not sure I understood. Did you mean one of these?",
  greeting: "{greeting}!",
  actionFailed: "Sorry, something went wrong on our side. Please try again.",
  busy: "I'm still working on your previous message. Please try again in a moment.",
  conversationMismatch: "This conversation belongs to a different account. Please start a new chat.",
  menuLabel: "Back to the main menu",
  invalidAnswer: "That doesn't look right. Please try again.",
  tooManyFiles: "That's more files than I can take here. Please send fewer files.",
  fileTooLarge: "One of the files is too large. Please send a smaller file.",
  optionsLabel: "Please choose one:",
  confirmQuestion: "Did you mean this? Tap it to continue.",
};

/**
 * Merges consumer overrides over the defaults. An override that is not a string (or is empty)
 * is ignored rather than trusted, so a bad config value can never make the bot send a blank
 * bubble.
 *
 * @param overrides Partial strings from `GuidedServerConfig.strings`.
 * @returns A complete string table.
 */
export function resolveGuidedStrings(overrides?: Partial<GuidedStrings>): GuidedStrings {
  const resolved: GuidedStrings = { ...DEFAULT_GUIDED_STRINGS };
  if (!overrides) return resolved;
  for (const key of Object.keys(DEFAULT_GUIDED_STRINGS) as Array<keyof GuidedStrings>) {
    const value = overrides[key];
    if (typeof value === "string" && value.length > 0) resolved[key] = value;
  }
  return resolved;
}
