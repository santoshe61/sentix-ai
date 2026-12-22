import { normalizeText } from "./matcher.js";

/**
 * Recognises a plain greeting ("hi", "hiii", "hello", "good morning", "gud evening", "namaste",
 * "hi there") so the guided engine can answer it in kind instead of treating it as an
 * unrecognised menu choice. Zero dependencies, English plus a few common romanised greetings.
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

/** Longest text, in words, still considered a greeting; keeps the check cheap and strict. */
const MAX_WORDS = 6;

/**
 * Detects a greeting.
 *
 * @param text Raw text from the user.
 * @returns The greeting to answer with, capitalised ("Hi", "Good morning", "Namaste"), or `null`
 *   when the text is not purely a greeting. A time-of-day greeting wins over a plain one in a
 *   combined text ("hi, good evening" answers "Good evening").
 */
export function detectGreeting(text: string): string | null {
  const words = normalizeText(text).split(" ").filter((word) => word.length > 0);
  if (words.length === 0 || words.length > MAX_WORDS) return null;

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
