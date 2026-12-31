import {
  GUIDED_START_VALUE,
  normalizeRichText,
  validateAnswer,
  type AnswerIssue,
  type AttachmentRequestBlock,
  type ChatError,
  type ChatEvent,
  type LocationAnswer,
  type LocationRequestBlock,
  type OptionsBlock,
  type TextInputBlock,
} from "@sentix-ai/protocol";
import type {
  ActionNode,
  ActionResult,
  AskNode,
  AttachNode,
  EndNode,
  GuidedContext,
  GuidedFile,
  GuidedFlow,
  Localizable,
  GuidedNode,
  GuidedOption,
  GuidedStepEventPayload,
  GreetingRule,
  GuidedStrings,
  GuidedIssueDescriber,
  GuidedStringsResolver,
  IntentCandidate,
  IntentMatcher,
  LocateNode,
  MessageNode,
  MultiMessageNode,
  MultiOption,
  Store,
} from "@sentix-ai/types";
import { authzError, internalError } from "../errors/chat-error.js";
import { deriveUserBindingKey } from "../auth/user-binding.js";
import { normalizeText } from "./matcher.js";
import { detectGreeting } from "./greetings.js";
import { toSignalEvents } from "../signals.js";
import { MAX_MEDIA_PER_RESULT, isUiBlock, type MediaBlock } from "@sentix-ai/protocol";
import type { GuidedMedia } from "@sentix-ai/types";
import { mergeGuidedStrings } from "./strings.js";

/**
 * The guided-mode conversation engine: given one user turn and the conversation's saved state,
 * it decides which node of the flow to show next, runs consumer callbacks where the flow says
 * so, and emits the resulting protocol events. No language model is involved anywhere.
 *
 * The engine is transport-agnostic on purpose. It takes already-verified input
 * (`GuidedTurnInput`) and writes plain `ChatEvent`s through a callback; the HTTP entry point
 * (`createSentixGuidedServer`) owns request parsing, authentication, sequencing and streaming.
 *
 * Interpretation order for one turn (see the guided-mode design doc section 4):
 *  1. a tapped option's machine value (`selection`),
 *  2. text equal to an offered option's label or value (case-insensitive),
 *  3. a global command ("menu", "start over", "back", ...),
 *  4. intent matching on the current options, then on the root menu,
 *  5. otherwise the flow's `onUnmatched` node.
 * Free text never runs an action by itself: a text match (steps 4) that would land on an action
 * node is turned into a "did you mean" confirmation the user must tap.
 */

/** How the user's input was interpreted; reported through `GuidedEngineOptions.onStep`. For an
 *  `ask` answer or an uploaded file the engine reports `"label"` and `"selection"`
 *  respectively (the user explicitly supplied the input), and `"none"` when the input was
 *  rejected and the question asked again. */
export type GuidedMatchedBy = GuidedStepEventPayload["matchedBy"];

/** Reserved option value of the built-in "back to the main menu" choice. */
export const GUIDED_MENU_VALUE = "__menu__";
/** Reserved option value of an `attach` node's skip choice. */
export const GUIDED_SKIP_VALUE = "__skip__";

/** Typed phrases that always mean "go back to the start" (compared after normalisation). */
const GLOBAL_COMMANDS = new Set(["menu", "main menu", "start over", "startover", "restart", "back", "home"]);

/** Safety valve against flows that loop through nodes without ever waiting for the user (for
 *  example an action whose result always points at another action). */
const MAX_NODE_HOPS = 12;

/** The saved shape version; bump when `ConversationState` changes incompatibly. A stored value
 *  with another version is treated as "no conversation yet" rather than guessed at. */
const STATE_VERSION = 1;

/**
 * One option the user could pick right now, as saved in the conversation state. Saved with its
 * target (`next`) because runtime-built options (from actions or functions) cannot be rebuilt
 * from the flow definition on the next turn.
 */
interface OfferedOption {
  label: string;
  value: string;
  next: string;
  description?: string;
  phrases?: string[];
  /** Values merged into the conversation's fields when this option is chosen. */
  set?: Record<string, unknown>;
}

/**
 * Everything the engine remembers about one conversation between turns. Stored in the `Store`
 * as JSON-compatible data so any shared `Store` (for example Redis-backed) works across several
 * server processes.
 */
interface ConversationState {
  v: number;
  /** The node the user is currently on. */
  nodeId: string;
  /** What the user may tap or type right now. */
  offered: OfferedOption[];
  /** Answers and values collected so far (`ask` answers, `ActionResult.set`). Must be
   *  JSON-compatible. */
  fields: Record<string, unknown>;
  /** Milliseconds since the epoch of the last turn. */
  lastActivity: number;
  /** Binding key of the verified user this conversation belongs to, or `null` while anonymous. */
  boundUser: string | null;
}

/** Tunables and collaborators of a `GuidedEngine`. */
export interface GuidedEngineOptions<TAuthUser> {
  flow: GuidedFlow<TAuthUser>;
  store: Store;
  strings: GuidedStrings;
  /** Per-turn texts (see `GuidedServerConfig.strings`); merged over `strings` at the start of each turn. */
  stringsResolver?: GuidedStringsResolver<TAuthUser>;
  /** Extra greetings to recognise (see `GuidedServerConfig.greetings`). */
  greetings?: GreetingRule[];
  /** Extra "go back to the start" phrases (see `GuidedServerConfig.commands`). */
  commands?: string[];
  /** Also send a media block as text for a client that did not list `media` (see `GuidedServerConfig.legacyMediaFallback`). */
  legacyMediaFallback?: boolean;
  /** Words the message of a failed answer per turn (see `GuidedServerConfig.describeIssue`). */
  describeIssue?: GuidedIssueDescriber<TAuthUser>;
  matchIntent: IntentMatcher;
  /** Idle expiry of the saved state, refreshed on every turn. */
  conversationTtlSeconds: number;
  /** Prefix of every `Store` key the engine writes. Default `"guided:"`. */
  keyPrefix?: string;
  /** How long a per-conversation turn lock lives if the process dies mid-turn. Default 30. */
  lockTtlSeconds?: number;
  /** Called once per finished turn; `createSentixGuidedServer` forwards it as the `guidedStep` event. */
  onStep?: (step: GuidedStepEventPayload) => void;
  /** Clock override for tests. */
  now?: () => number;
}

/** What the engine needs to know about one incoming turn. All of it already verified. */
export interface GuidedTurnInput<TAuthUser> {
  conversationId: string;
  turnId: string;
  /** The message text (an option's label when the user tapped one). May be empty. */
  text: string;
  /** `message.selection.value` when the user answered an options card: the tapped option's value,
   *  or an array of values for a `multiple` card. */
  selectionValue?: string | string[];
  /** The verified user, or undefined for an anonymous visitor. */
  authUser?: TAuthUser;
  locale?: string;
  /** `ChatTurnRequest.uiKinds`: the optional block kinds the client says it can draw. */
  uiKinds?: string[];
  /** Files delivered with this turn, already checked for size and real content type. */
  files?: GuidedFile[];
  /** The place the user shared (`message.location`), already shape-checked by the server. Personal
   *  data: it is saved in the node's field and never put in an event. */
  location?: LocationAnswer;
  /**
   * Aborted when the client has gone away. The engine then finishes without starting anything
   * new that has side effects: an `action` or file handler that has not started yet is skipped
   * and the conversation is left where it was, so the user can simply tap again after
   * reconnecting. Code that already started is never interrupted.
   */
  signal?: AbortSignal;
}

/** Thrown inside a turn when the client is gone before consumer code was about to run. */
class TurnCancelledError extends Error {
  constructor() {
    super("guided turn cancelled: client disconnected");
    this.name = "TurnCancelledError";
  }
}

/** Mutable bookkeeping for the one turn being processed. */
interface TurnRun<TAuthUser> {
  input: GuidedTurnInput<TAuthUser>;
  /** The engine's own texts for this turn (the defaults, or what the per-turn resolver returned). */
  strings: GuidedStrings;
  emit: (event: ChatEvent) => void;
  /** Working copy of the conversation state; saved at the end of a successful turn. */
  state: ConversationState;
  matchedBy: GuidedMatchedBy;
  /** True for the first message of a brand-new conversation (nothing was shown to the user yet). */
  firstMessage: boolean;
  /** Nodes entered so far this turn, bounded by `MAX_NODE_HOPS`. */
  hops: number;
}

/** Result of intent matching, already mapped back to offered options. */
interface IntentHit {
  option: OfferedOption;
  method: "phrase" | "fuzzy";
  /** The matcher's own confidence (0-1), used to pick between two tentative answers. */
  confidence: number;
  /** Present when several options tied, or for a tentative answer; the user is asked to choose. */
  alternatives?: OfferedOption[];
  /** Only a best guess: never followed automatically, the user is asked "did you mean". */
  tentative?: boolean;
}

// `deriveUserBindingKey` moved to `../auth/user-binding.ts` so the LLM server binds users the same
// way; re-exported here so existing imports keep working.
export { deriveUserBindingKey };

/** Strict check of a stored value; anything unexpected means "treat as a new conversation". */
function parseState(value: unknown, hasNode: (id: string) => boolean): ConversationState | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.v !== STATE_VERSION || typeof v.nodeId !== "string") return null;
  // The flow may have changed since the state was saved (a deploy removed a node): start over
  // instead of walking into a node that no longer exists.
  if (!hasNode(v.nodeId)) return null;
  if (typeof v.lastActivity !== "number") return null;
  if (v.boundUser !== null && typeof v.boundUser !== "string") return null;
  if (typeof v.fields !== "object" || v.fields === null || Array.isArray(v.fields)) return null;
  if (!Array.isArray(v.offered)) return null;
  for (const entry of v.offered) {
    if (typeof entry !== "object" || entry === null) return null;
    const o = entry as Record<string, unknown>;
    if (typeof o.label !== "string" || typeof o.value !== "string" || typeof o.next !== "string") return null;
  }
  // structuredClone: the default in-memory Store hands back its own object, and this turn
  // mutates the state, so work on a private copy (also what makes "restore on failure" safe).
  return structuredClone(v) as unknown as ConversationState;
}

/**
 * The engine itself. One instance serves every conversation of a server; all per-conversation
 * data lives in the `Store`, never on the instance, so several processes can serve the same
 * conversation (one turn at a time, see `handleTurn`).
 */
export class GuidedEngine<TAuthUser = unknown> {
  private readonly flow: GuidedFlow<TAuthUser>;
  private readonly store: Store;
  private readonly strings: GuidedStrings;
  private readonly stringsResolver: GuidedStringsResolver<TAuthUser> | undefined;
  private readonly greetings: GreetingRule[] | undefined;
  /** The built-in commands plus the server's own, already normalised. */
  private readonly commands: ReadonlySet<string>;
  /** See `GuidedEngineOptions.legacyMediaFallback`. */
  private readonly legacyMediaFallback: boolean;
  private readonly describeIssue: GuidedIssueDescriber<TAuthUser> | undefined;
  private readonly matchIntent: IntentMatcher;
  private readonly ttl: number;
  private readonly keyPrefix: string;
  private readonly lockTtl: number;
  private readonly onStep?: GuidedEngineOptions<TAuthUser>["onStep"];
  private readonly now: () => number;
  /** Conversations with a turn in progress in *this* process. The `Store` lock covers other
   *  processes; this synchronous set closes the gap between two turns arriving in the same
   *  process before the asynchronous store lock is taken. */
  private readonly inFlight = new Set<string>();

  /**
   * @param options Flow, store, strings, matcher and tunables.
   */
  constructor(options: GuidedEngineOptions<TAuthUser>) {
    this.flow = options.flow;
    this.store = options.store;
    this.strings = options.strings;
    this.stringsResolver = options.stringsResolver;
    this.greetings = options.greetings;
    this.describeIssue = options.describeIssue;
    this.legacyMediaFallback = options.legacyMediaFallback === true;
    this.commands = new Set([...GLOBAL_COMMANDS, ...(options.commands ?? []).map(normalizeText).filter((phrase) => phrase !== "")]);
    this.matchIntent = options.matchIntent;
    this.ttl = options.conversationTtlSeconds;
    this.keyPrefix = options.keyPrefix ?? "guided:";
    this.lockTtl = options.lockTtlSeconds ?? 30;
    this.onStep = options.onStep;
    this.now = options.now ?? Date.now;
  }

  /**
   * The engine's own texts for one turn: the base table, with whatever the per-turn resolver
   * returned laid over it. A resolver that throws (or returns something unusable) never fails the
   * turn: the base table is used and the problem is logged.
   *
   * @param input The verified turn (the resolver sees its locale, user and conversation id).
   * @returns A complete string table.
   */
  private async resolveStrings(input: GuidedTurnInput<TAuthUser>): Promise<GuidedStrings> {
    if (!this.stringsResolver) return this.strings;
    try {
      const overrides = await this.stringsResolver({ locale: input.locale, authUser: input.authUser, conversationId: input.conversationId });
      return mergeGuidedStrings(this.strings, overrides);
    } catch (caught) {
      console.error("[sentix] the guided `strings` resolver failed; using the default texts for this turn:", caught);
      return this.strings;
    }
  }

  /**
   * Processes one turn from start to finish: takes the conversation's turn lock, loads and
   * checks its state, interprets the input, renders the answer, saves the state and emits
   * `done`. Never throws: every failure becomes an `error` event followed by `done`, with no
   * internal error text exposed to the user.
   *
   * Only one turn per conversation runs at a time. A second turn arriving while one is in
   * progress is refused immediately with a retryable error rather than queued, which keeps the
   * implementation simple and never ties up a server process waiting.
   *
   * @param input The verified turn.
   * @param emit Receives every protocol event in order, ending with `done`.
   */
  async handleTurn(input: GuidedTurnInput<TAuthUser>, emit: (event: ChatEvent) => void): Promise<void> {
    const conversationId = input.conversationId;
    const finish = (): void => emit({ type: "done", turnId: input.turnId });
    // The engine's own texts for this turn, resolved before anything can need one (the busy refusal included).
    const strings = await this.resolveStrings(input);

    // Cheap, synchronous, same-process check first.
    if (this.inFlight.has(conversationId)) {
      emit({ type: "error", error: this.busyError(strings) });
      finish();
      return;
    }
    this.inFlight.add(conversationId);

    const lockKey = `${this.keyPrefix}lock:${conversationId}`;
    let lockHeld = false;
    try {
      // Cross-process lock: `incr` returns 1 only for the first caller inside the window.
      lockHeld = (await this.store.incr(lockKey, this.lockTtl)) === 1;
      if (!lockHeld) {
        emit({ type: "error", error: this.busyError(strings) });
        finish();
        return;
      }
      await this.runTurn(input, emit, strings);
    } catch {
      // Anything unexpected (store down, ...). The user never sees the raw error text.
      emit({
        type: "error",
        error: internalError("guided_internal", strings.actionFailed).chatError,
      });
    } finally {
      this.inFlight.delete(conversationId);
      if (lockHeld) {
        try {
          await this.store.delete(lockKey);
        } catch {
          // The lock expires by itself after `lockTtl` seconds.
        }
      }
    }
    // `done` is emitted exactly once: here for the normal and the caught-error paths. The early
    // busy returns above emit their own.
    finish();
  }

  /**
   * Which verified user a conversation is bound to, for callers outside a turn (stream resume
   * needs to apply the same ownership rule as a turn does).
   *
   * @param conversationId The conversation to look up.
   * @returns The binding key, or `null` when the conversation is anonymous or does not exist
   *   (any more).
   */
  async getBoundUser(conversationId: string): Promise<string | null> {
    const stored = parseState(await this.store.get(`${this.keyPrefix}state:${conversationId}`), (id) =>
      Object.prototype.hasOwnProperty.call(this.flow.nodes, id),
    );
    return stored?.boundUser ?? null;
  }

  /** The turn proper, running under the lock. May throw; `handleTurn` catches. */
  private async runTurn(input: GuidedTurnInput<TAuthUser>, emit: (event: ChatEvent) => void, strings: GuidedStrings): Promise<void> {
    const stateKey = `${this.keyPrefix}state:${input.conversationId}`;
    const stored = parseState(await this.store.get(stateKey), (id) => Object.prototype.hasOwnProperty.call(this.flow.nodes, id));
    const userKey = deriveUserBindingKey(input.authUser);

    // Binding (fixes S4 for guided mode): a conversation that belongs to a verified user may only
    // be continued by that same user. An anonymous request for a bound conversation is refused
    // too, so knowing a conversation id is never enough to read or continue someone's chat.
    if (stored && stored.boundUser !== null && stored.boundUser !== userKey) {
      emit({ type: "error", error: authzError("guided_conversation_mismatch", strings.conversationMismatch).chatError });
      return;
    }

    const isNew = stored === null;
    const before: ConversationState | null = stored ? structuredClone(stored) : null;
    const state: ConversationState =
      stored ?? { v: STATE_VERSION, nodeId: this.flow.start, offered: [], fields: {}, lastActivity: this.now(), boundUser: userKey };
    // An anonymous conversation that logs in becomes bound to that user from now on.
    if (state.boundUser === null && userKey !== null) state.boundUser = userKey;

    // Every message a flow author wrote goes through the rich-text clean-up, so an unknown span
    // class never reaches a client (the widget would drop it anyway; other channels show it as text).
    const emitClean = (event: ChatEvent): void =>
      emit(
        event.type === "text"
          ? { ...event, content: normalizeRichText(event.content), ...(event.hint ? { hint: normalizeRichText(event.hint) } : {}) }
          : event,
      );
    const run: TurnRun<TAuthUser> = { input, strings, emit: emitClean, state, matchedBy: "none", firstMessage: isNew, hops: 0 };

    try {
      await this.interpret(run, isNew);
    } catch (caught) {
      run.matchedBy = "none";
      // Throw away every change this turn made, whatever the reason.
      this.restoreAfterFailure(run, before, userKey);
      if (!(caught instanceof TurnCancelledError)) {
        // A consumer callback (or a malformed runtime option list) failed: apologise
        // generically and show the menu the user was on. (A cancelled turn says nothing: there
        // is nobody listening any more.)
        run.emit({ type: "text", content: run.strings.actionFailed });
        await this.reshowSafely(run);
      }
    }

    state.lastActivity = this.now();
    await this.store.set(stateKey, state, this.ttl);
    try {
      this.onStep?.({ conversationId: input.conversationId, turnId: input.turnId, nodeId: run.state.nodeId, matchedBy: run.matchedBy });
    } catch {
      // A throwing observer must never fail a turn that already succeeded and was saved.
    }
  }

  /** Puts the working state back to what it was before this turn (or a fresh start). */
  private restoreAfterFailure(run: TurnRun<TAuthUser>, before: ConversationState | null, userKey: string | null): void {
    const base: ConversationState =
      before ?? { v: STATE_VERSION, nodeId: this.flow.start, offered: [], fields: {}, lastActivity: this.now(), boundUser: userKey };
    if (base.boundUser === null && userKey !== null) base.boundUser = userKey;
    // Mutate in place: `run.state` is the object `runTurn` saves.
    Object.assign(run.state, base);
  }

  /** Re-shows the current menu after a failure; if even that fails, offers the plain menu. */
  private async reshowSafely(run: TurnRun<TAuthUser>): Promise<void> {
    try {
      await this.reshow(run);
    } catch {
      run.state.nodeId = this.flow.start;
      run.state.offered = [this.menuOption(run)];
      this.emitOptions(run, run.state.offered);
    }
  }

  // ---------------------------------------------------------------------------------------
  // Interpretation
  // ---------------------------------------------------------------------------------------

  /** Decides what the incoming turn means and renders the answer. */
  private async interpret(run: TurnRun<TAuthUser>, isNew: boolean): Promise<void> {
    const { input, state } = run;
    const text = input.text.trim();

    // The widget's "open the chat" turn, or the very first message of a brand-new conversation
    // that carries nothing to interpret: show the start node.
    if (input.selectionValue === GUIDED_START_VALUE || (isNew && text === "" && input.selectionValue === undefined)) {
      run.matchedBy = "selection";
      await this.restart(run);
      return;
    }

    // A brand-new conversation whose first message already says something ("I want to pay my
    // bill") is interpreted against the start menu. Prepare that menu silently first.
    if (isNew) {
      const startNode = this.flow.nodes[this.flow.start];
      if (startNode?.kind !== "message") {
        await this.restart(run);
        return;
      }
      state.offered = await this.resolveOptions(run, startNode);
    }

    const node = this.flow.nodes[state.nodeId];
    if (node.kind === "ask") {
      await this.handleAnswer(run, node);
      return;
    }
    if (node.kind === "attach" && input.files && input.files.length > 0) {
      await this.handleFiles(run, node, input.files);
      return;
    }
    if (node.kind === "locate") {
      await this.handleLocation(run, node);
      return;
    }
    // A pick of several is one answer to the whole card, not a choice among routes.
    if (node.kind === "message" && node.multiple === true) {
      await this.handleMultiAnswer(run, node);
      return;
    }
    await this.handleChoice(run, node);
  }

  /** Steps 1-5 of the interpretation order, for nodes that offer options. */
  private async handleChoice(run: TurnRun<TAuthUser>, node: GuidedNode<TAuthUser>): Promise<void> {
    const { input, state } = run;
    const text = input.text.trim();

    // 1. Machine value of a tapped option. A stale value (not on the current menu) is ignored
    //    and the text steps below get their chance, since the label travels as the text too.
    if (input.selectionValue !== undefined) {
      const tapped = state.offered.find((o) => o.value === input.selectionValue);
      if (tapped) return this.choose(run, tapped, "selection");
    }

    if (text !== "") {
      // 2. Text equal to an offered label or value.
      const lowered = text.toLowerCase();
      const typed = state.offered.find((o) => o.label.trim().toLowerCase() === lowered || o.value.trim().toLowerCase() === lowered);
      if (typed) return this.choose(run, typed, "label");

      // 3. Global commands.
      if (this.commands.has(normalizeText(text))) {
        run.matchedBy = "command";
        return this.restart(run);
      }

      // 4. Intent matching: the current options first, then the root menu.
      //    A confident answer from either list wins; if both are only guesses, the stronger
      //    guess is the one the user is asked about.
      const here = await this.matchAmong(run, text, state.offered);
      const root = here && !here.tentative ? null : state.nodeId === this.flow.start ? null : await this.matchAmong(run, text, await this.rootOptions(run));
      const hit = here && !here.tentative ? here : root && !root.tentative ? root : here && root ? (root.confidence > here.confidence ? root : here) : (here ?? root);
      // A plain greeting that no menu entry claimed ("hi", "Good morning") is answered in kind.
      // A confident match above wins, so a flow that deliberately routes "hello" keeps working.
      if (!hit || hit.tentative) {
        const greeting = detectGreeting(text, this.greetings);
        if (greeting !== null) return this.greet(run, greeting);
      }
      // The very first message of a conversation that the bot did not confidently understand
      // ("hello", or anything off-menu) is not an error and not a guess to confirm: the user has
      // seen nothing yet, so they get the welcome and the menu, with no apology in front.
      if (run.firstMessage && (!hit || hit.tentative)) {
        run.matchedBy = "none";
        return this.restart(run);
      }
      if (hit) return this.handleIntentHit(run, hit);
    }

    // 5. Nothing matched.
    run.matchedBy = "none";
    // Same rule for a first message that carried no text to read (for example a stale selection).
    if (run.firstMessage) return this.restart(run);
    if (node.kind === "attach") {
      // Someone on a file request typed instead of uploading: ask for the file again.
      run.emit({ type: "text", content: run.strings.unmatched });
      await this.reshow(run);
      return;
    }
    run.emit({ type: "text", content: run.strings.unmatched });
    await this.enterNode(run, this.flow.onUnmatched);
  }

  /**
   * Answers a greeting in kind ("Hi!", "Good morning!"), then shows the menu: the welcome and
   * start options when this is the first message or the user is already on the start node, or
   * the options they were looking at otherwise, so a stray "hi" never throws away their place.
   */
  private async greet(run: TurnRun<TAuthUser>, greeting: string): Promise<void> {
    run.matchedBy = "command";
    run.emit({ type: "text", content: run.strings.greeting.replace("{greeting}", greeting) });
    if (run.firstMessage || run.state.nodeId === this.flow.start) return this.restart(run);
    await this.reshow(run);
  }

  /** The user picked `option` (by tap or by typing its label). */
  private async choose(run: TurnRun<TAuthUser>, option: OfferedOption, matchedBy: GuidedMatchedBy): Promise<void> {
    run.matchedBy = matchedBy;
    // The built-in menu choice also forgets what was collected; a fresh start is what it says.
    if (option.value === GUIDED_MENU_VALUE) run.state.fields = {};
    if (option.set) Object.assign(run.state.fields, option.set);
    await this.enterNode(run, option.next);
  }

  /** Back to the start node, forgetting collected fields. */
  private async restart(run: TurnRun<TAuthUser>): Promise<void> {
    run.state.fields = {};
    await this.enterNode(run, this.flow.start);
  }

  /** Acts on a result from intent matching (a tie, a risky target, or a clean match). */
  private async handleIntentHit(run: TurnRun<TAuthUser>, hit: IntentHit): Promise<void> {
    run.matchedBy = hit.method;

    // A tie, or only a guess: ask instead of acting. The shortlist always ends with the way back
    // to the menu, so someone whose text was misread is never forced to pick a wrong entry.
    // (A guess is asked about even when it is the only one: it is below the bar for acting.)
    if (hit.tentative || (hit.alternatives && hit.alternatives.length > 1)) {
      const guesses = hit.alternatives && hit.alternatives.length > 0 ? hit.alternatives : [hit.option];
      // The menu choice may itself be among the guesses (on an `end` node it is the only option);
      // it is appended once, below.
      const shortlist = guesses.filter((option) => option.value !== GUIDED_MENU_VALUE);
      run.emit({ type: "text", content: hit.tentative ? run.strings.suggest : run.strings.disambiguate });
      run.state.offered = [...shortlist, this.menuOption(run)];
      this.emitOptions(run, run.state.offered);
      return;
    }

    // Free text must never run an action by itself: ask the user to tap to confirm instead.
    if (this.flow.nodes[hit.option.next]?.kind === "action") {
      run.emit({ type: "text", content: run.strings.confirmQuestion });
      run.state.offered = [hit.option];
      this.emitOptions(run, run.state.offered);
      return;
    }

    // Same as a tap: whatever the option records (for example which list item it stands for).
    if (hit.option.set) Object.assign(run.state.fields, hit.option.set);
    await this.enterNode(run, hit.option.next);
  }

  /**
   * Runs the matcher over `options` and maps the answer back to them. A matcher that throws or
   * answers with an unknown value counts as "no match" (a broken matcher must not break the bot).
   */
  private async matchAmong(run: TurnRun<TAuthUser>, text: string, options: OfferedOption[]): Promise<IntentHit | null> {
    if (options.length === 0) return null;
    const byValue = new Map<string, OfferedOption>();
    for (const option of options) if (!byValue.has(option.value)) byValue.set(option.value, option);

    const candidates: IntentCandidate[] = [...byValue.values()].map((option) => ({
      value: option.value,
      label: option.label,
      // The target node's own phrases count too, so a flow author can put keywords on a node.
      phrases: [...(option.phrases ?? []), ...(this.flow.nodes[option.next]?.phrases ?? [])],
    }));

    let match;
    try {
      match = await this.matchIntent(text, candidates, { nodeId: run.state.nodeId });
    } catch {
      return null;
    }
    const winner = match ? byValue.get(match.value) : undefined;
    if (!match || !winner) return null;

    const alternatives = match.alternatives
      ?.map((candidate) => byValue.get(candidate.value))
      .filter((option): option is OfferedOption => option !== undefined);
    return { option: winner, method: match.method, confidence: match.confidence, alternatives, tentative: match.tentative === true };
  }

  /** Options of the start node (the "root-level entries" free text may jump to from anywhere). */
  private async rootOptions(run: TurnRun<TAuthUser>): Promise<OfferedOption[]> {
    const startNode = this.flow.nodes[this.flow.start];
    if (startNode?.kind !== "message") return [];
    try {
      return await this.resolveOptions(run, startNode);
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------------------------------
  // Answers to questions and file requests
  // ---------------------------------------------------------------------------------------

  /** The user's turn is the answer to an `ask` node. */
  private async handleAnswer(run: TurnRun<TAuthUser>, node: AskNode<TAuthUser>): Promise<void> {
    const text = run.input.text.trim();

    // A way out of a question: the global commands still work.
    if (this.commands.has(normalizeText(text))) {
      run.matchedBy = "command";
      return this.restart(run);
    }
    if (node.requiresAuth && !this.isLoggedIn(run)) return this.renderAuthRequired(run);

    // The rules the question carried (`required`, `validations`, the input type's own shape) are
    // checked here against the node's definition, never against anything the widget reports: a
    // client that skipped its own checks still cannot get a bad answer through. The author's own
    // `validate` only runs on an answer that already passed them.
    const askBlock = await this.textInputBlock(run, node);
    const issue = validateAnswer(askBlock, text);
    // An empty answer that got past the check above is a skipped optional question (`required:
    // false`); there is nothing for the author's `validate` to look at.
    const complaint = issue ? await this.issueText(run, issue, askBlock) : text === "" ? null : node.validate?.(text, this.context(run));
    if (typeof complaint === "string") {
      // Rejected: say why and ask again. The saved state is unchanged.
      run.matchedBy = "none";
      run.emit({ type: "text", content: complaint === "" ? run.strings.invalidAnswer : complaint });
      await this.renderAsk(run, node);
      return;
    }

    run.matchedBy = "label";
    run.state.fields[node.save] = text;
    await this.enterNode(run, node.next);
  }

  /**
   * The user's turn answers a `locate` node: it should carry a shared place (`input.location`).
   *
   * The place is checked against THIS node's own block (`required`, valid ranges), never against
   * anything the widget reports. A turn with no place is asked again, except that an empty one on
   * an optional node means "skip" (nothing is saved). Typed words are not an address here: the
   * answer must be a real place, so the question is shown again with the reason. The global
   * commands ("menu", ...) still work as a way out. The place is saved in `ctx.fields[save]` and is
   * deliberately not mentioned in any event.
   */
  private async handleLocation(run: TurnRun<TAuthUser>, node: LocateNode<TAuthUser>): Promise<void> {
    const text = run.input.text.trim();
    const place = run.input.location;

    if (this.commands.has(normalizeText(text))) {
      run.matchedBy = "command";
      return this.restart(run);
    }
    if (node.requiresAuth && !this.isLoggedIn(run)) return this.renderAuthRequired(run);

    // No place and no words on an optional question is the user choosing to skip it.
    const skipped = place === undefined && text === "" && node.required === false;
    // Words without a place are never an answer, even to an optional question.
    const locateBlock = await this.locationBlock(run, node);
    const issue = skipped ? null : place === undefined && text !== "" ? ({ code: "required", message: "" } satisfies AnswerIssue) : validateAnswer(locateBlock, place);
    if (issue) {
      run.matchedBy = "none";
      run.emit({ type: "text", content: await this.issueText(run, issue, locateBlock) });
      await this.renderLocate(run, node);
      return;
    }

    run.matchedBy = "selection";
    if (place !== undefined) run.state.fields[node.save] = place;
    await this.enterNode(run, node.next);
  }

  /** The user's turn carries files for an `attach` node. */
  private async handleFiles(run: TurnRun<TAuthUser>, node: AttachNode<TAuthUser>, files: GuidedFile[]): Promise<void> {
    if (node.requiresAuth && !this.isLoggedIn(run)) return this.renderAuthRequired(run);

    // The same rules the file request carried (count, size per file), checked against the node's
    // own definition. `combine` is a widget-side feature: the server just receives the (already
    // merged) file, but an older widget that ignores `combine` sends the pictures separately, so
    // `attachBlock` allows up to the combine limit as well.
    const attachRequest = await this.attachBlock(run, node);
    const issue = validateAnswer(attachRequest, files);
    if (issue) {
      run.matchedBy = "none";
      // The two limits have their own wording in `GuidedStrings`; anything else uses the
      // protocol's message.
      run.emit({ type: "text", content: await this.issueText(run, issue, attachRequest) });
      await this.renderAttach(run, node);
      return;
    }

    run.matchedBy = "selection";
    this.throwIfCancelled(run);
    const result = await node.onFiles(this.context(run), files);
    await this.applyResult(run, result);
  }

  /**
   * The user's turn answers a `multiple` message node: an array of picked option values.
   *
   * The array is checked against the options THIS node offered (saved in the state) and against
   * the node's `validations`, so a forged value or a count outside `min`/`max` is refused here
   * even if the widget let it through. An accepted answer is saved as an array in
   * `ctx.fields[save]`, each picked option's `set` is merged in the order picked, and the flow
   * continues at the node's `next`.
   *
   * A turn that is not an array answer (a typed "menu", a stray sentence, the single tap of a
   * channel without multi-select such as WhatsApp) is read the normal way. A single tap of one
   * offered option is the one exception: it counts as a pick of exactly that option, so a channel
   * that can only send one value at a time still works.
   */
  private async handleMultiAnswer(run: TurnRun<TAuthUser>, node: MultiMessageNode<TAuthUser>): Promise<void> {
    const { input, state } = run;
    const sent = input.selectionValue;

    // Which values this turn picked, or null when it is not an answer to the card at all.
    let picks: string[] | null = null;
    if (Array.isArray(sent)) {
      picks = sent;
    } else if (typeof sent === "string" && sent !== GUIDED_MENU_VALUE && state.offered.some((o) => o.value === sent)) {
      picks = [sent];
    }
    if (picks === null) return this.handleChoice(run, node);

    if (node.requiresAuth && !this.isLoggedIn(run)) return this.renderAuthRequired(run);

    // Validate against what was offered, never against what the client says it was offered.
    const choiceBlock = this.optionsBlock(run, node, state.offered);
    const issue = validateAnswer(choiceBlock, picks);
    if (issue) {
      run.matchedBy = "none";
      run.emit({ type: "text", content: await this.issueText(run, issue, choiceBlock) });
      await this.reshow(run);
      return;
    }

    run.matchedBy = "selection";
    for (const value of picks) {
      const option = state.offered.find((o) => o.value === value);
      if (option?.set) Object.assign(state.fields, option.set);
    }
    state.fields[node.save] = picks;
    await this.enterNode(run, node.next);
  }

  // ---------------------------------------------------------------------------------------
  // Rendering nodes
  // ---------------------------------------------------------------------------------------

  /**
   * Moves the conversation to `nodeId` and renders it. This is the single place a node is
   * "entered", so the `requiresAuth` gate lives here: an anonymous user never gets inside a
   * protected node, and its action never runs.
   */
  private async enterNode(run: TurnRun<TAuthUser>, nodeId: string): Promise<void> {
    if (++run.hops > MAX_NODE_HOPS) throw new Error("guided flow looped without waiting for the user");
    const node = this.flow.nodes[nodeId];
    if (!node) throw new Error(`unknown guided node "${nodeId}"`);

    if (node.requiresAuth && !this.isLoggedIn(run)) {
      await this.renderAuthRequired(run);
      return;
    }

    run.state.nodeId = nodeId;
    switch (node.kind) {
      case "message":
        return this.renderMessage(run, node);
      case "ask":
        return this.renderAsk(run, node);
      case "attach":
        return this.renderAttach(run, node);
      case "locate":
        return this.renderLocate(run, node);
      case "action":
        return this.runAction(run, node);
      case "end":
        return this.renderEnd(run, node);
      default:
        // `handoff` is rejected by `validateFlow`; reaching it means a flow skipped validation.
        throw new Error(`unsupported guided node kind "${(node as { kind: string }).kind}"`);
    }
  }

  /** Shows a `message` node: its text, then its options. */
  private async renderMessage(run: TurnRun<TAuthUser>, node: MessageNode<TAuthUser> | MultiMessageNode<TAuthUser>): Promise<void> {
    const text = await this.localized(run, node.text);
    const hint = await this.localized(run, node.hint);
    const optionsLabel = await this.localized(run, node.optionsLabel);
    const options = await this.resolveOptions(run, node);
    const media = typeof node.media === "function" ? await node.media(this.context(run)) : node.media;
    run.emit({ type: "text", content: text, ...(hint ? { hint } : {}) });
    this.emitMedia(run, media);
    // A runtime-built list that came out empty would leave the user stuck: offer the menu.
    run.state.offered = options.length > 0 ? options : [this.menuOption(run)];
    this.emitOptions(run, run.state.offered, node, optionsLabel);
  }

  /** The `text_input` block an `ask` node shows: the node's `input` plus its label. The same
   *  block is what an answer is checked against, so what is asked and what is accepted agree. */
  private async textInputBlock(run: TurnRun<TAuthUser>, node: AskNode<TAuthUser>): Promise<TextInputBlock> {
    const prompt = await this.localized(run, node.prompt);
    const input = typeof node.input === "function" ? await node.input(this.context(run)) : node.input;
    return { ...input, kind: "text_input", label: input.label ?? prompt };
  }

  /**
   * Resolves a piece of flow text for this turn: a plain string as is, a function called with the
   * turn's context. A function that returns anything but a string is a flow bug and fails the turn
   * like a throwing callback (generic apology, place kept), instead of sending garbage to the user.
   *
   * @param run The turn (gives the callback its context).
   * @param value The text, or a function producing it. `undefined` stays `undefined`.
   * @returns The resolved text.
   */
  private async localized(run: TurnRun<TAuthUser>, value: Localizable<TAuthUser>): Promise<string>;
  private async localized(run: TurnRun<TAuthUser>, value: Localizable<TAuthUser> | undefined): Promise<string | undefined>;
  private async localized(run: TurnRun<TAuthUser>, value: Localizable<TAuthUser> | undefined): Promise<string | undefined> {
    if (value === undefined) return undefined;
    const text = typeof value === "function" ? await value(this.context(run)) : value;
    if (typeof text !== "string") throw new Error("a guided flow text function must return a string");
    return text;
  }

  /**
   * Shows pictures and videos a flow declared, in order. A block that does not pass the protocol's
   * `media` rules is not sent: the viewer gets its `fallback` text (else its caption) instead, so
   * a bad URL costs the picture, never the conversation. Extra blocks past the per-result cap are
   * dropped with a warning. Never throws.
   *
   * @param run The turn.
   * @param blocks The declared media (may be `undefined` or not an array).
   */
  private emitMedia(run: TurnRun<TAuthUser>, blocks: GuidedMedia[] | undefined): void {
    if (blocks === undefined || blocks === null) return;
    if (!Array.isArray(blocks)) {
      console.warn("[sentix] guided flow: \"media\" must be an array; ignored.");
      return;
    }
    let shown = 0;
    for (const raw of blocks) {
      if (shown >= MAX_MEDIA_PER_RESULT) {
        console.warn(`[sentix] guided flow: more than ${MAX_MEDIA_PER_RESULT} media blocks; the rest are dropped.`);
        break;
      }
      shown += 1;
      const block = { ...raw, kind: "media" } as MediaBlock;
      if (isUiBlock(block)) {
        run.emit({ type: "ui", block });
        // A widget built before `media` existed cannot draw the block and would show only "this
        // version can't display this". When the host opted in, the same picture also goes as text
        // (caption and address) to any client that did not say it can draw media. A client that did
        // (the current widget, WhatsApp) never sees the extra line.
        if (this.legacyMediaFallback && !run.input.uiKinds?.includes("media")) {
          run.emit({ type: "text", content: block.caption ? `${block.caption}\n${block.url}` : block.url });
        }
        continue;
      }
      console.warn("[sentix] guided flow: a media block was refused (needs type image|video and an https url without credentials); sending its fallback text.");
      const text = typeof raw?.fallback === "string" && raw.fallback !== "" ? raw.fallback : typeof raw?.caption === "string" ? raw.caption : "";
      if (text !== "") run.emit({ type: "text", content: text });
    }
  }

  /** Shows an `ask` node as a text-input card (its prompt is the card's label). */
  private async renderAsk(run: TurnRun<TAuthUser>, node: AskNode<TAuthUser>): Promise<void> {
    run.state.offered = [];
    run.emit({ type: "ui", block: await this.textInputBlock(run, node) });
  }

  /**
   * The `attachment_request` block an `attach` node shows, and the one uploaded files are checked
   * against. The most files allowed is the node's `validations.max`, else the `combine` limit
   * (an older widget that ignores `combine` sends the pictures separately), else 1, unless the node
   * says `multiple` without a limit.
   */
  private async attachBlock(run: TurnRun<TAuthUser>, node: AttachNode<TAuthUser>): Promise<AttachmentRequestBlock> {
    const label = await this.localized(run, node.prompt);
    const hint = await this.localized(run, node.hint);
    const declaredMax = node.validations?.max === undefined ? undefined : Number(node.validations.max);
    const max = declaredMax ?? node.combine?.maxFiles ?? (node.multiple ? undefined : 1);
    const multiple = node.multiple === true || (max !== undefined && max > 1);
    const validations = { ...node.validations, ...(max !== undefined && max > 1 ? { max } : {}) };
    // Without `multiple` exactly one file is accepted, so a stray `max: 1` says nothing new.
    if (!multiple || max === 1) delete validations.max;
    return {
      kind: "attachment_request",
      label,
      accept: node.accept,
      ...(multiple ? { multiple } : {}),
      ...(node.required !== undefined ? { required: node.required } : {}),
      ...(Object.keys(validations).length > 0 ? { validations } : {}),
      ...(node.combine ? { combine: node.combine } : {}),
      ...(hint !== undefined ? { hint } : {}),
    };
  }

  /** Shows an `attach` node as a file request, plus its skip choice when it has one. */
  private async renderAttach(run: TurnRun<TAuthUser>, node: AttachNode<TAuthUser>): Promise<void> {
    run.emit({ type: "ui", block: await this.attachBlock(run, node) });
    run.state.offered = node.skip ? [{ label: await this.localized(run, node.skip.label), value: GUIDED_SKIP_VALUE, next: node.skip.next }] : [];
    if (run.state.offered.length > 0) this.emitOptions(run, run.state.offered);
  }

  /** The `location_request` block a `locate` node shows, and the one a shared place is checked
   *  against, so what is asked and what is accepted agree. */
  private async locationBlock(run: TurnRun<TAuthUser>, node: LocateNode<TAuthUser>): Promise<LocationRequestBlock> {
    const label = await this.localized(run, node.prompt);
    const hint = await this.localized(run, node.hint);
    return {
      kind: "location_request",
      label,
      ...(hint !== undefined ? { hint } : {}),
      ...(node.required !== undefined ? { required: node.required } : {}),
    };
  }

  /** Shows a `locate` node as a location card (its prompt is the card's label). */
  private async renderLocate(run: TurnRun<TAuthUser>, node: LocateNode<TAuthUser>): Promise<void> {
    run.state.offered = [];
    run.emit({ type: "ui", block: await this.locationBlock(run, node) });
  }

  /** Runs an `action` node's consumer code and shows what it returned. */
  private async runAction(run: TurnRun<TAuthUser>, node: ActionNode<TAuthUser>): Promise<void> {
    // Checked again right before consumer code runs (the plan requires it for actions), even
    // though `enterNode` already gates every node.
    if (node.requiresAuth && !this.isLoggedIn(run)) return this.renderAuthRequired(run);
    this.throwIfCancelled(run);
    const result = await node.run(this.context(run));
    await this.applyResult(run, result);
  }

  /** Stops the turn before consumer code with side effects starts, if the client is gone. */
  private throwIfCancelled(run: TurnRun<TAuthUser>): void {
    if (run.input.signal?.aborted) throw new TurnCancelledError();
  }

  /** Shows an `end` node: its text and a way back (to `next`, else to the start). */
  private async renderEnd(run: TurnRun<TAuthUser>, node: EndNode<TAuthUser>): Promise<void> {
    const text = await this.localized(run, node.text);
    const hint = await this.localized(run, node.hint);
    run.emit({ type: "text", content: text, ...(hint ? { hint } : {}) });
    run.state.offered = [{ ...this.menuOption(run), next: node.next ?? this.flow.start }];
    this.emitOptions(run, run.state.offered);
  }

  /**
   * Shows what an action or file handler returned: messages, an optional link button, then
   * either the node it points to (`next`, which wins), the options it built, or just the way
   * back to the menu so the user is never left without something to tap.
   */
  private async applyResult(run: TurnRun<TAuthUser>, result: ActionResult): Promise<void> {
    if (result.set) Object.assign(run.state.fields, result.set);
    const messages = result.messages ?? [];
    messages.forEach((message, i) => {
      // The hint belongs to the last bubble, so it reads as a note under the whole answer.
      const hint = i === messages.length - 1 ? result.hint : undefined;
      run.emit({ type: "text", content: message, ...(hint ? { hint } : {}) });
    });
    if (result.link) run.emit({ type: "ui", block: { kind: "link_button", label: result.link.label, url: result.link.url } });
    this.emitMedia(run, result.media);
    // Notifications for the host page come after the visible messages and before the options.
    for (const signal of toSignalEvents(result.signals, "guided flow")) run.emit(signal);

    if (result.next !== undefined) {
      await this.enterNode(run, result.next);
      return;
    }
    const options = result.options ? this.checkOptions(result.options) : [];
    run.state.offered = options.length > 0 ? options : [this.menuOption(run)];
    this.emitOptions(run, run.state.offered);
  }

  /** The "log in first" answer: explanatory text and a link button. The user stays where they
   *  were (`run.state` is never touched here) and, unless the flow sets `authRequired.reshow:
   *  false`, their current menu is shown again so they are never stranded. */
  private async renderAuthRequired(run: TurnRun<TAuthUser>): Promise<void> {
    const auth = this.flow.authRequired;
    if (auth) {
      const text = await this.localized(run, auth.text);
      const linkLabel = await this.localized(run, auth.linkLabel);
      run.emit({ type: "text", content: text });
      run.emit({
        type: "ui",
        block: {
          kind: "link_button",
          label: linkLabel,
          url: auth.linkUrl,
          // Only set when the flow asked for it, so the default block stays exactly as before.
          ...(auth.newTab === undefined ? {} : { newTab: auth.newTab }),
        },
      });
      // Login link only: `state.nodeId` / `offered` stay as they were, so a typed message or a
      // later tap still resolves against the previous menu and gets this prompt again.
      if (auth.reshow === false) return;
    }
    await this.reshow(run);
  }

  /** Renders the node recorded in the state again (used after an error or a refusal). */
  private async reshow(run: TurnRun<TAuthUser>): Promise<void> {
    const node = this.flow.nodes[run.state.nodeId];
    if (node?.kind === "ask") return this.renderAsk(run, node);
    if (node?.kind === "attach") return this.renderAttach(run, node);
    if (node?.kind === "locate") return this.renderLocate(run, node);
    if (run.state.offered.length === 0) run.state.offered = [this.menuOption(run)];
    // The same card as before the error: a message node keeps drawing its options the way it chose.
    const messageNode = node?.kind === "message" ? node : undefined;
    this.emitOptions(run, run.state.offered, messageNode, await this.localized(run, messageNode?.optionsLabel));
  }

  // ---------------------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------------------

  /**
   * The `options` block for `options`, with the display fields of `node` when a `message` node
   * chose any. Each field is left out of the block when the node did not set it, so a plain card is
   * byte-for-byte what older servers sent.
   */
  private optionsBlock(run: TurnRun<TAuthUser>, node: MessageNode<TAuthUser> | MultiMessageNode<TAuthUser> | undefined, options: OfferedOption[], label?: string): OptionsBlock {
    return {
      kind: "options",
      // The node's own heading (already resolved) wins over the per-turn table, which may still be
      // in the language the user just left.
      label: label || run.strings.optionsLabel,
      options: options.map((o) => ({ label: o.label, value: o.value, ...(o.description !== undefined ? { description: o.description } : {}) })),
      ...(node?.display !== undefined ? { display: node.display } : {}),
      ...(node?.searchable !== undefined ? { searchable: node.searchable } : {}),
      ...(node?.multiple === true ? { multiple: true } : {}),
      ...(node?.defaultValue !== undefined ? { defaultValue: node.defaultValue } : {}),
      ...(node?.validations !== undefined ? { validations: node.validations } : {}),
    };
  }

  /**
   * Emits an options card for `options`.
   * @param node The `message` node the options belong to, when they are its own: it supplies
   *   `display`, `searchable`, `multiple`, `defaultValue` and `validations`. Left out for the
   *   engine's own cards (a shortlist, the menu button, a skip choice), which are always buttons.
   * @param label The node's resolved `optionsLabel`, when it set one; otherwise the `strings` value.
   */
  private emitOptions(run: TurnRun<TAuthUser>, options: OfferedOption[], node?: MessageNode<TAuthUser> | MultiMessageNode<TAuthUser>, label?: string): void {
    run.emit({ type: "ui", block: this.optionsBlock(run, node, options, label) });
  }

  /** The text to show for a failed answer. A missing answer uses the flow's own "invalid answer"
   *  wording (`GuidedStrings.invalidAnswer`, so a translated flow stays translated); any other
   *  rule says what was wrong. */
  private async issueText(run: TurnRun<TAuthUser>, issue: AnswerIssue, block: TextInputBlock | OptionsBlock | AttachmentRequestBlock | LocationRequestBlock): Promise<string> {
    // The host's own wording first (per turn, so it can follow the user's language).
    if (this.describeIssue) {
      try {
        const custom = await this.describeIssue(issue, { ...this.context(run), block });
        if (typeof custom === "string" && custom !== "") return custom;
      } catch (caught) {
        console.error("[sentix] guided `describeIssue` failed; using the default wording:", caught);
      }
    }
    // The file request's two limits have their own wording in `GuidedStrings`.
    if (block.kind === "attachment_request") {
      if (issue.code === "max") return run.strings.tooManyFiles;
      if (issue.code === "maxSizeMB") return run.strings.fileTooLarge;
    }
    return issue.code === "required" ? run.strings.invalidAnswer : issue.message;
  }

  /** Resolves a `message` node's options (static or function) and validates them. */
  private async resolveOptions(run: TurnRun<TAuthUser>, node: MessageNode<TAuthUser> | MultiMessageNode<TAuthUser>): Promise<OfferedOption[]> {
    const raw = typeof node.options === "function" ? await node.options(this.context(run)) : node.options;
    // A pick of several has no per-option route: every option continues at the node's own `next`.
    return this.checkOptions(raw, node.multiple === true ? node.next : undefined);
  }

  /**
   * Validates runtime option lists: labels and values non-empty and unique (case-insensitive,
   * because answers come back as labels) and every target an existing node. A bad list is a bug
   * in the consumer's code, so it throws and the turn takes the generic-apology path.
   * @param fixedNext Destination for every option, used by a `multiple` node whose options carry
   *   none of their own.
   */
  private checkOptions(options: Array<GuidedOption | MultiOption>, fixedNext?: string): OfferedOption[] {
    const labels = new Set<string>();
    const values = new Set<string>();
    return options.map((option) => {
      const label = option.label.trim().toLowerCase();
      const value = option.value.trim().toLowerCase();
      if (!label || !value || labels.has(label) || values.has(value)) throw new Error("invalid or duplicate guided option");
      const next = fixedNext ?? ("next" in option ? option.next : undefined);
      if (next === undefined || !Object.prototype.hasOwnProperty.call(this.flow.nodes, next)) throw new Error(`guided option points at unknown node "${String(next)}"`);
      labels.add(label);
      values.add(value);
      const offered: OfferedOption = { label: option.label, value: option.value, next };
      if (option.description !== undefined) offered.description = option.description;
      if (option.phrases !== undefined) offered.phrases = option.phrases;
      if (option.set !== undefined) offered.set = option.set;
      return offered;
    });
  }

  /** The built-in "back to the main menu" choice. */
  private menuOption(run: TurnRun<TAuthUser>): OfferedOption {
    return { label: run.strings.menuLabel, value: GUIDED_MENU_VALUE, next: this.flow.start };
  }

  /** Whether this turn carries a verified user. */
  private isLoggedIn(run: TurnRun<TAuthUser>): boolean {
    return run.input.authUser !== undefined && run.input.authUser !== null;
  }

  /** The context object handed to consumer callbacks. `fields` is the live working copy, so a
   *  callback reading it sees everything collected so far. */
  private context(run: TurnRun<TAuthUser>): GuidedContext<TAuthUser> {
    return {
      conversationId: run.input.conversationId,
      authUser: run.input.authUser,
      fields: run.state.fields,
      locale: run.input.locale,
    };
  }

  /** The error for a turn that arrived while another one was running. */
  private busyError(strings: GuidedStrings): ChatError {
    return { category: "other", code: "guided_turn_in_progress", message: strings.busy, retryable: true };
  }
}
