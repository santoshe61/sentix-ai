import type { AnswerIssue, AttachmentRequestBlock, LocationRequestBlock, OptionsBlock, TextInputBlock } from "@sentix-ai/protocol";
import type { GuidedContext, GuidedFlow } from "./guided-flow.js";
import type { IntentMatcher } from "./intent.js";
import type { VerifyAuth } from "./auth.js";
import type { Store, TieredStoreOptions } from "./store.js";
import type { SecurityConfig } from "./security.js";
import type { GatewayConfig } from "./gateway.js";
import type { WhatsAppConfig } from "./backend-config.js";

/**
 * Every user-visible string the engine itself writes (as opposed to flow text the consumer
 * authors). English defaults; override any key through `GuidedServerConfig.strings`.
 */
export interface GuidedStrings {
  /** Shown before the `onUnmatched` node when the user's text is not understood. */
  unmatched: string;
  /** Shown above a "did you mean" list when several options matched equally well. */
  disambiguate: string;
  /** Shown above a "did you mean" list when the text was only partly understood: the entries
   *  are guesses, so nothing is run until the user taps one (or the menu choice). */
  suggest: string;
  /** Reply to a plain greeting such as "hi" or "good morning", shown above the menu. `{greeting}`
   *  is replaced by the greeting in kind ("Hi", "Good morning", "Namaste"). */
  greeting: string;
  /** Generic apology when a consumer callback throws. No internal error text is ever shown. */
  actionFailed: string;
  /** Shown when a turn arrives while the previous one is still being processed. */
  busy: string;
  /** Shown when the conversation belongs to a different user. */
  conversationMismatch: string;
  /** Label of the built-in "back to the start" choice. */
  menuLabel: string;
  /** Shown when an `ask` answer fails with no validator message. */
  invalidAnswer: string;
  /** Shown when more files arrive than the `attach` node allows. */
  tooManyFiles: string;
  /** Shown when an uploaded file is larger than the `attach` node's `maxSizeMB`. */
  fileTooLarge: string;
  /** Heading of every options card the engine renders (the node's own text is a separate
   *  bubble above it). */
  optionsLabel: string;
  /** Shown above a single suggested option when free text matched an entry that would run an
   *  action: free text never runs an action by itself, so the user is asked to tap to confirm. */
  confirmQuestion: string;
}

/**
 * One extra greeting the guided engine should recognise on top of its built-in ones (see
 * `GuidedServerConfig.greetings`). Use it for greetings in your users' languages.
 */
export interface GreetingRule {
  /**
   * Tested against the **whole message after normalisation** (lower-cased, accents on Latin,
   * Greek and Cyrillic letters removed, punctuation turned into single spaces; see
   * `normalizeText`), so anchor it with `^` and `$`, and it may match several words
   * (for example `/^sat sri akal$/`). A pattern with the `g` or `y` flag is rejected, because
   * those make `RegExp.test` stateful.
   */
  pattern: RegExp;
  /** What `GuidedStrings.greeting`'s `{greeting}` is replaced with when this rule matches. */
  canonical: string;
}

/**
 * Resolves the engine's own texts for one turn, so they can follow the user's language (or any
 * other per-user choice). Called once at the start of every turn with who is asking; the result is
 * merged over the defaults (a missing or empty key keeps the default). It may be async. If it
 * throws, the turn goes on with the defaults and the error is logged: a failing resolver never
 * fails a turn.
 */
export type GuidedStringsResolver<TAuthUser = unknown> = (context: {
  /** BCP-47 tag the client sent (the web widget always sends one; WhatsApp sends one only if the host resolves it). */
  locale?: string;
  /** The verified user, or undefined for an anonymous visitor. */
  authUser?: TAuthUser;
  conversationId: string;
}) => Partial<GuidedStrings> | Promise<Partial<GuidedStrings>>;

/**
 * Words the message for an answer that broke one of its question's own rules (a minimum length,
 * a pattern, a file too large, ...), so it can follow the user's language. Called once per
 * failed answer, with the issue's stable `code` and, where the rule has one, its `limit`, plus
 * the turn's context and the question `block` that was asked (so a `min` on a number can be
 * told from a `min` on a count of files). Return `undefined` (or an empty string) to keep the
 * default wording: `GuidedStrings` for `required`, `max` / `maxSizeMB` of a file request, and
 * the protocol's English message for everything else. It may be async. If it throws, the default
 * wording is used and the error is logged. An `ask` node's own `validate` function is not
 * affected: it already returns its own text.
 */
export type GuidedIssueDescriber<TAuthUser = unknown> = (
  issue: AnswerIssue,
  context: GuidedContext<TAuthUser> & { block: TextInputBlock | OptionsBlock | AttachmentRequestBlock | LocationRequestBlock },
) => string | undefined | Promise<string | undefined>;

export interface GuidedServerConfig<TAuthUser = unknown> {
  flow: GuidedFlow<TAuthUser>;
  /** Anonymous visitors are allowed: a `null` result means "no user", never an error. */
  verifyAuth?: VerifyAuth<TAuthUser>;
  /** Pass a shared `Store` (for example Redis-backed) when running several processes. */
  store?: Store | TieredStoreOptions;
  security?: SecurityConfig;
  gateway?: Pick<GatewayConfig, "rateLimits" | "maxAttachmentRequestBytes">;
  /** Replaces the built-in keyword matcher. */
  matchIntent?: IntentMatcher;
  /**
   * Texts the engine writes itself. A plain object overrides them for everyone; a function
   * (`GuidedStringsResolver`) is called every turn, so the texts can follow the user's language.
   * Anything the engine says before it knows who is asking (a request that fails validation, an
   * unexpected server error) uses the defaults or the plain-object form.
   */
  strings?: Partial<GuidedStrings> | GuidedStringsResolver<TAuthUser>;
  /**
   * Extra greetings recognised before the built-in ones (English plus a few romanised and
   * native-script words). Consulted only when no menu entry claimed the text, so a flow that
   * routes "hello" itself keeps working.
   */
  greetings?: GreetingRule[];
  /**
   * Extra typed phrases that mean "go back to the start", on top of the built-in English ones
   * (`menu`, `main menu`, `start over`, `startover`, `restart`, `back`, `home`). Words from several
   * languages can sit in one list. Each phrase is compared to the user's message after it is
   * normalised (lower-cased, accents folded on Latin, Greek and Cyrillic letters, punctuation
   * ignored), so write it the natural way. They also work as a way out of a question.
   */
  commands?: string[];
  /**
   * Also send each `media` block as plain text (its caption and address) to a client that did not
   * say it can draw media (`ChatTurnRequest.uiKinds` lacks `"media"`). Widgets released before the
   * `media` block show only "this version can't display this" for it, so the picture and its link
   * would be lost. Off by default: a custom channel that draws media itself cannot be told apart
   * from an old widget and would get the link twice. Turn it on while old widget builds are still
   * in use; the current widget and the WhatsApp channel declare support and are not affected.
   */
  legacyMediaFallback?: boolean;
  /**
   * Words the message for an answer that broke its question's own rules, per turn. See
   * `GuidedIssueDescriber`. Unset: the default English wording (`strings` for the required and
   * file-limit cases).
   */
  describeIssue?: GuidedIssueDescriber<TAuthUser>;
  /** Idle expiry of conversation state, refreshed on every turn. Default 1800. */
  conversationTtlSeconds?: number;
  /**
   * Also answer on WhatsApp: the same flow, over Meta's webhook at `/webhooks/whatsapp`. This is
   * the same config object `createSentixServer` takes. Buttons and lists carry the options, and
   * a typed reply or a file counts as the answer to the question being asked. No `storageAdaptor`
   * is needed: a guided conversation's place is kept in the `Store`.
   */
  whatsapp?: WhatsAppConfig;
}
