import type { GreetingRule } from "@sentix-ai/types";
import { normalizeText } from "./matcher.js";

/**
 * Recognises a plain greeting ("hi", "hiii", "hello", "good morning", "gud evening", "namaste",
 * "hi there") so the guided engine can answer it in kind instead of treating it as an
 * unrecognised menu choice. Zero dependencies: English, a few common romanised greetings and a few
 * native-script ones (Hindi, Punjabi, Arabic). A server adds its own through `GuidedServerConfig.greetings`.
 *
 * Only a text made entirely of greeting words (plus a few harmless fillers such as "there") counts:
 * "hello, I lost my parcel" is not a greeting and is read as the question it is.
 */

/** Words that may follow or precede a greeting without changing its meaning. */
const FILLERS = new Set(["there", "all", "everyone", "team", "bot", "sir", "madam", "mam", "friend", "dear", "buddy", "again", "folks"]);

/** Times of day accepted after "good" / "gud" (typo and slang forms map to the real word). */
const PARTS: Record<string, string> = {
  morning: "morning",
  mornin: "morning",
  afternoon: "afternoon",
  evening: "evening",
  night: "night",
  day: "day",
};

/** Single-word greetings, tried in order; the first pattern that matches decides the canonical form. */
const SINGLE_WORD: Array<{ pattern: RegExp; canonical: string }> = [
  { pattern: /^h+i+$/, canonical: "Hi" }, // hi, hii, hiii
  { pattern: /^h+y+$/, canonical: "Hi" }, // hy, hyy
  { pattern: /^h+e+y+$/, canonical: "Hey" }, // hey, heyy, heyyy
  { pattern: /^h+[ea]+l+o+w?$/, canonical: "Hello" }, // hello, helo, hellooo, hellow, hallo
  { pattern: /^hullo$/, canonical: "Hello" },
  { pattern: /^(namaste|namaskar|namaskaram)$/, canonical: "Namaste" },
  { pattern: /^(salaam|salam)$/, canonical: "Salaam" },
  { pattern: /^greetings$/, canonical: "Greetings" },
  { pattern: /^howdy$/, canonical: "Howdy" },
];

/**
 * Built-in greetings in other scripts, tried against the whole normalised text (so a greeting may
 * be several words). Kept short on purpose: this is a starting set, and a server that serves another
 * language adds its own rules (`GuidedServerConfig.greetings`) rather than growing this table.
 */
const NATIVE_GREETINGS: GreetingRule[] = [
  { pattern: /^(नमस्ते|नमस्कार)( जी)?$/u, canonical: "नमस्ते" }, // Hindi
  { pattern: /^सत(ि)? श्री अकाल$/u, canonical: "सत श्री अकाल" }, // Hindi spelling of the Punjabi greeting
  { pattern: /^ਸਤ(ਿ)? ਸ੍ਰੀ ਅਕਾਲ$/u, canonical: "ਸਤ ਸ੍ਰੀ ਅਕਾਲ" }, // Punjabi
  { pattern: /^(السلام عليكم|مرحبا)$/u, canonical: "السلام عليكم" }, // Arabic
];

/** Longest text, in words, still considered a greeting; keeps the check cheap and strict. */
const MAX_WORDS = 6;

/**
 * Detects a greeting.
 *
 * Rules are tried in this order: the `extra` rules the server configured, then the built-in
 * native-script rules (both against the whole normalised text), then the built-in word-by-word
 * English and romanised logic. The first hit wins, so a server can override a built-in answer.
 *
 * @param text Raw text from the user.
 * @param extra Extra rules from `GuidedServerConfig.greetings`. A rule whose pattern has the `g`
 *   or `y` flag is skipped (those flags make `RegExp.test` remember its position between calls).
 * @returns The greeting to answer with, capitalised ("Hi", "Good morning", "Namaste"), or `null`
 *   when the text is not purely a greeting. A time-of-day greeting wins over a plain one in a
 *   combined text ("hi, good evening" answers "Good evening").
 */
export function detectGreeting(text: string, extra: readonly GreetingRule[] = []): string | null {
  const whole = normalizeText(text);
  const words = whole.split(" ").filter((word) => word.length > 0);
  if (words.length === 0 || words.length > MAX_WORDS) return null;

  // Whole-text rules first: they can describe a multi-word greeting the word loop below cannot.
  for (const rule of [...extra, ...NATIVE_GREETINGS]) {
    if (rule.pattern.global || rule.pattern.sticky) continue;
    if (rule.pattern.test(whole)) return rule.canonical;
  }

  let first: string | null = null;
  let timeOfDay: string | null = null;

  for (let i = 0; i < words.length; i++) {
    const word = words[i];

    // "good morning", "gud evening", "good day"
    const part = PARTS[words[i + 1] ?? ""];
    if ((word === "good" || word === "gud") && part !== undefined) {
      const phrase = `Good ${part}`;
      timeOfDay ??= phrase;
      first ??= phrase;
      i += 1;
      continue;
    }

    const single = SINGLE_WORD.find((entry) => entry.pattern.test(word));
    if (single) {
      first ??= single.canonical;
      continue;
    }

    if (FILLERS.has(word)) continue;
    // Any other word means this is a real message, not just a greeting.
    return null;
  }

  return timeOfDay ?? first;
}
