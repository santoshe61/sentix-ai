import type { IntentCandidate, IntentMatch } from "@sentix-ai/types";

/**
 * The built-in, zero-dependency intent matcher for guided mode: keyword overlap with a small
 * typo tolerance. It is deliberately simple and predictable, because a wrong guess in a menu bot
 * is worse than asking again; anything it is unsure about falls through to "no match" and the
 * engine shows the menu. A consumer can replace it entirely through
 * `GuidedServerConfig.matchIntent`.
 *
 * How a score is built, for one candidate:
 *  1. The candidate contributes several "sources": its label and each configured phrase.
 *  2. Each source and the user's text are normalised and split into tokens (see `tokenize`).
 *  3. For every token of a source we look for the best-matching token in the user's text: an
 *     exact match scores 1, a near match (small edit distance) scores a little less, otherwise 0.
 *  4. `coverage` = average of those per-token scores: "how much of the source did the user say".
 *  5. `precision` = share of the user's tokens that were used: "how focused was the user's text".
 *  6. score = the better of `coverage * (0.7 + 0.3 * precision)` ("the user said the whole
 *     source, maybe inside a longer sentence") and `precision * (0.5 + 0.5 * coverage)` ("the
 *     user said something short and focused that is a real part of the source").
 * The candidate's score is the best of its sources. Text in a script the flow does not use
 * (for example Devanagari against English labels) shares no tokens, so it scores 0 everywhere
 * and the result is "no match".
 */

/** Tunables for the built-in matcher. All optional. */
export interface BuiltinMatcherOptions {
  /** Minimum score (0-1) for a match to count. Default 0.6. */
  threshold?: number;
  /**
   * Minimum score (0-1) for a candidate to be offered as a "did you mean" guess when nothing
   * reaches `threshold`. Such a result is `tentative`: the engine never routes on it, it only
   * asks the user. Default 0.3. Set it to `threshold` or more (or 1) to turn suggestions off.
   */
  suggestThreshold?: number;
  /** Candidates scoring within this margin of the best one are reported as `alternatives`
   *  ("did you mean ..."). Default 0.1. */
  tieMargin?: number;
  /** Most alternatives reported on a tie. Default 3. */
  maxAlternatives?: number;
  /** Longest edit distance tolerated for a typo (also limited by word length). Default 2. */
  maxEditDistance?: number;
  /** Words ignored when tokenising (case-insensitive, already-normalised form not required).
   *  Replaces the built-in English list when given. */
  stopWords?: string[];
}

/** Small English list: filler that appears in almost every sentence and carries no routing
 *  signal. Overridable through `BuiltinMatcherOptions.stopWords`. */
const DEFAULT_STOP_WORDS = [
  "a", "an", "the", "i", "me", "my", "we", "our", "you", "your", "to", "of", "for", "and", "or",
  "is", "are", "am", "it", "in", "on", "at", "with", "about", "want", "need", "like", "please",
  "can", "could", "would", "how", "do", "does", "have", "has", "get", "some", "help",
];

/**
 * Combining marks that follow a Latin, Greek or Cyrillic letter. In those scripts a mark is an
 * accent, and dropping it lets a user on a plain keyboard match an accented label. Only a mark
 * directly after such a letter counts (the lookbehind), so the rule never touches other scripts.
 */
const ACCENT_ON_LATIN_GREEK_CYRILLIC = /(?<=[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu;

/** Zero-width joiner and non-joiner: used inside words in Devanagari, Bengali, Persian and others. */
const ZERO_WIDTH_JOINERS = /[‌‍]/g;

/**
 * Normalises free text for comparison, for any script:
 *  1. lower-case;
 *  2. Unicode NFKD, which splits an accented Latin letter into base + mark (and maps compatibility
 *     forms such as full-width letters to plain ones);
 *  3. remove the marks that are only accents (after a Latin, Greek or Cyrillic letter), so an
 *     accented word equals its plain-keyboard spelling;
 *  4. recompose with NFC, so the same word typed as precomposed or decomposed characters is one
 *     string. Marks in other scripts (vowel signs, the virama, Arabic harakat) are part of the
 *     word and are **kept**: removing them used to turn a Hindi greeting into a different word
 *     and made distinct words compare equal;
 *  5. drop zero-width joiners (they pick a letter form inside a word, never split it);
 *  6. turn every other character that is not a letter, a mark or a digit into a space, and
 *     collapse runs of spaces.
 *
 * @param text Raw text from the user or from the flow.
 * @returns The normalised string (possibly empty).
 */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(ACCENT_ON_LATIN_GREEK_CYRILLIC, "")
    .normalize("NFC")
    .replace(ZERO_WIDTH_JOINERS, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/** A token written entirely in Latin letters: the only kind the English plural rule applies to. */
const LATIN_WORD = /^\p{Script=Latin}+$/u;

/**
 * Normalises, splits on spaces, drops stop words and applies a very light plural stripping
 * (a trailing "s" on Latin words longer than three letters, so "bills" matches "bill"; words in
 * other scripts are never stripped, since an "s"-ending rule means nothing there).
 *
 * @param text Raw text.
 * @param stopWords Normalised stop-word set.
 * @returns The content tokens, in order.
 */
export function tokenize(text: string, stopWords: ReadonlySet<string>): string[] {
  const tokens: string[] = [];
  for (const raw of normalizeText(text).split(" ")) {
    if (raw.length === 0 || stopWords.has(raw)) continue;
    const isPlural = LATIN_WORD.test(raw) && raw.length > 3 && raw.endsWith("s") && !raw.endsWith("ss");
    tokens.push(isPlural ? raw.slice(0, -1) : raw);
  }
  return tokens;
}

/**
 * Edit distance with adjacent transpositions (optimal string alignment), abandoning early once
 * every cell in a row exceeds `limit` so the cost stays tiny for the short tokens we compare.
 *
 * @param a First token.
 * @param b Second token.
 * @param limit Largest distance of interest.
 * @returns The distance, or `limit + 1` when it is larger than `limit`.
 */
export function boundedEditDistance(a: string, b: string, limit: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previousPrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      // Transposition of two adjacent characters ("pasword" vs "passwrod") counts as one edit.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, previousPrevious[j - 2] + 1);
      }
      current.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > limit) return limit + 1;
    previousPrevious = previous;
    previous = current;
  }
  return Math.min(previous[b.length], limit + 1);
}

/** The built-in matcher's precise type: synchronous (never a Promise), and still assignable to
 *  the general `IntentMatcher` that `GuidedServerConfig.matchIntent` accepts. */
export type BuiltinMatcher = (text: string, candidates: IntentCandidate[], ctx?: { nodeId: string }) => IntentMatch | null;

/** Result of scoring one source text against the user's tokens. */
interface SourceScore {
  score: number;
  /** True when every source token matched exactly (no typo tolerance was needed). */
  exact: boolean;
}

/**
 * Creates the built-in matcher.
 *
 * @param options Optional tunables.
 * @returns An `IntentMatcher` (synchronous) usable as `GuidedServerConfig.matchIntent`'s default.
 */
export function createBuiltinMatcher(options: BuiltinMatcherOptions = {}): BuiltinMatcher {
  const threshold = options.threshold ?? 0.6;
  const suggestThreshold = options.suggestThreshold ?? 0.3;
  const tieMargin = options.tieMargin ?? 0.1;
  const maxAlternatives = options.maxAlternatives ?? 3;
  const maxEditDistance = options.maxEditDistance ?? 2;
  const stopWords = new Set((options.stopWords ?? DEFAULT_STOP_WORDS).map((w) => normalizeText(w)));

  /**
   * How far a token may differ and still count as the same word: none for very short words
   * (too many false positives), one edit for medium words, two for long ones.
   */
  function allowedDistance(length: number): number {
    if (length < 4) return 0;
    return Math.min(maxEditDistance, length < 8 ? 1 : 2);
  }

  /** Scores one source (label or phrase) against the user's tokens. */
  function scoreSource(sourceTokens: string[], queryTokens: string[]): SourceScore {
    if (sourceTokens.length === 0 || queryTokens.length === 0) return { score: 0, exact: false };
    const usedQueryTokens = new Set<number>();
    let total = 0;
    let exact = true;
    for (const sourceToken of sourceTokens) {
      let best = 0;
      let bestIndex = -1;
      let bestExact = false;
      for (let q = 0; q < queryTokens.length; q++) {
        const queryToken = queryTokens[q];
        if (queryToken === sourceToken) {
          best = 1;
          bestIndex = q;
          bestExact = true;
          break;
        }
        const limit = Math.min(allowedDistance(sourceToken.length), allowedDistance(queryToken.length));
        if (limit === 0) continue;
        const distance = boundedEditDistance(sourceToken, queryToken, limit);
        if (distance <= limit) {
          // A near match is worth a bit less than an exact one, shrinking with the distance.
          const value = 1 - distance / Math.max(sourceToken.length, queryToken.length) - 0.05;
          if (value > best) {
            best = value;
            bestIndex = q;
          }
        }
      }
      if (best > 0) usedQueryTokens.add(bestIndex);
      if (!bestExact) exact = false;
      total += best;
    }
    const coverage = total / sourceTokens.length;
    const precision = usedQueryTokens.size / queryTokens.length;
    // Two ways to be a good match, take the better one:
    //  - the user said (nearly) everything the source says, possibly inside a longer sentence;
    //  - the user said something short and focused that is a real part of the source ("billing"
    //    for "Billing questions"). A single word out of a long sentence does not qualify, since
    //    precision then drops below the threshold.
    const sayingTheSource = coverage * (0.7 + 0.3 * precision);
    const focusedPart = precision * (0.5 + 0.5 * coverage);
    return { score: Math.max(sayingTheSource, focusedPart), exact };
  }

  return (text: string, candidates: IntentCandidate[]): IntentMatch | null => {
    const queryTokens = tokenize(text, stopWords);
    if (queryTokens.length === 0 || candidates.length === 0) return null;

    const scored: Array<{ candidate: IntentCandidate; score: number; exact: boolean }> = [];
    for (const candidate of candidates) {
      let best: SourceScore = { score: 0, exact: false };
      for (const source of [candidate.label, ...candidate.phrases]) {
        const result = scoreSource(tokenize(source, stopWords), queryTokens);
        if (result.score > best.score) best = result;
      }
      // Keep weaker candidates too (down to the suggestion bar); they are only used below when
      // nothing reaches the real threshold.
      if (best.score >= Math.min(threshold, suggestThreshold)) scored.push({ candidate, ...best });
    }
    if (scored.length === 0) return null;

    // Highest score first; ties keep the flow's own order (Array.prototype.sort is stable).
    scored.sort((x, y) => y.score - x.score);

    if (scored[0].score < threshold) {
      // Nothing is good enough to act on, but something is close enough to ask about. Strict by
      // design: the user must tap a guess, it is never followed automatically.
      const guesses = scored.slice(0, maxAlternatives);
      return {
        value: guesses[0].candidate.value,
        confidence: guesses[0].score,
        method: "fuzzy",
        tentative: true,
        alternatives: guesses.map((entry) => entry.candidate),
      };
    }
    // Only candidates that reached the real threshold take part in a confident answer.
    const confident = scored.filter((entry) => entry.score >= threshold);
    const winner = confident[0];
    const close = confident.filter((entry) => winner.score - entry.score <= tieMargin).slice(0, maxAlternatives);

    const match: IntentMatch = {
      value: winner.candidate.value,
      confidence: Math.min(1, winner.score),
      method: winner.exact ? "phrase" : "fuzzy",
    };
    if (close.length > 1) match.alternatives = close.map((entry) => entry.candidate);
    return match;
  };
}
