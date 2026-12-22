/**
 * Pluggable intent matching for guided mode (`GuidedServerConfig.matchIntent`). The built-in
 * matcher is a zero-dependency keyword/typo matcher; a consumer can replace it with any
 * function (for instance one that calls a model) without touching the engine, which only ever
 * sees this shape.
 */

/**
 * One thing the user's free text could mean: an option of the node currently on screen, or a
 * root-level entry reachable from anywhere.
 */
export interface IntentCandidate {
  /** Stable id of the candidate: the option's `value`. */
  value: string;
  /** What the user sees (the option label). */
  label: string;
  /** Extra keywords that should route here, from `GuidedOption.phrases` and the target node's
   *  own `phrases`. */
  phrases: string[];
}

/** A successful match. `confidence` is in the range 0-1; the engine does not interpret it
 *  beyond reporting it, the matcher has already applied its own threshold. */
export interface IntentMatch {
  /** `IntentCandidate.value` of the winning candidate. */
  value: string;
  confidence: number;
  /** How the match was made, reported on the `guidedStep` event. */
  method: "phrase" | "fuzzy";
  /** Set when several candidates scored within the tie margin: the engine then shows just these
   *  as a "did you mean" list instead of picking one silently. Includes the winner. */
  alternatives?: IntentCandidate[];
  /**
   * `true` when this is only a best guess, below the bar for acting on it. The engine then never
   * routes to it: it asks "did you mean ...?" with `alternatives` (or just the winner when that
   * is absent) plus the way back to the menu, and the user taps one. Lets a matcher stay strict
   * about what it acts on while still helping when the text was only partly understood.
   * Optional; a matcher that never sets it behaves as before.
   */
  tentative?: boolean;
}

/**
 * Decides which candidate, if any, a piece of free text refers to. May be synchronous or
 * asynchronous. Return `null` when nothing matches well enough: the engine then shows the
 * flow's `onUnmatched` node. `ctx.nodeId` is the node the user is currently on.
 */
export type IntentMatcher = (
  text: string,
  candidates: IntentCandidate[],
  ctx: { nodeId: string },
) => Promise<IntentMatch | null> | IntentMatch | null;
