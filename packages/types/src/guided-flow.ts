import type { AttachmentAccept, AttachmentRequestBlock, ImageCombineOptions, LocationRequestBlock, OptionsBlock, TextInputBlock } from "@sentix-ai/protocol";

/**
 * The flow definition a consumer writes for guided mode: a fixed tree (or graph) of nodes the
 * engine walks, with no language model involved. Everything here is plain data plus a few
 * callbacks, so a flow can live in a single module and be validated at startup
 * (`validateFlow`, in `apps/api/src/guided`).
 */

export type { ImageCombineOptions };

/** Fields every node kind may carry. */
export interface GuidedNodeBase {
  /** When true the node (and any action it runs) needs a verified user. Anonymous users get
   *  `GuidedFlow.authRequired` (text plus a link button) instead, and the node does not run. */
  requiresAuth?: boolean;
  /** Keywords or short phrases that route free text to this node. */
  phrases?: string[];
  /**
   * Node ids this node can send the conversation to at runtime: the `next` an action or file
   * handler may return, or the `next` of options built by a function. Optional and only for
   * checking: `validateFlow` verifies that each id exists and counts it as an edge, so a typo is
   * caught when the server starts and the "unreachable node" check can stay on for flows that use
   * code. The engine itself ignores it. When any code-driven node leaves it out, that check is
   * skipped, because nothing says where such a node may lead.
   */
  targets?: string[];
}

/** One choice shown under a `message` node (or returned from an action at runtime). */
export interface GuidedOption {
  /** Shown to the user. Also what the widget sends back as message text when tapped, so labels
   *  must be unique within a node (case-insensitive). */
  label: string;
  /** Machine value, sent as `message.selection.value`. Unique within a node. */
  value: string;
  /** Optional muted second line under the label. */
  description?: string;
  /** Node id to continue at when chosen. */
  next: string;
  /** Extra keywords that route free text to this option. */
  phrases?: string[];
  /**
   * Merged into `ctx.fields` when this option is chosen, by tap or by typing it. This is how a
   * list built at runtime (a user's orders, say) tells the next node WHICH item was picked:
   * `{ label: "Order #1001", value: "o-1001", next: "order-detail", set: { orderId: "1001" } }`.
   * JSON-compatible values only, since fields are saved in the `Store`.
   */
  set?: Record<string, unknown>;
}

/** The per-turn context handed to callbacks. */
export interface GuidedContext<TAuthUser = unknown> {
  conversationId: string;
  /** The verified user, or undefined for an anonymous visitor. */
  authUser?: TAuthUser;
  /** Everything collected so far in this conversation (`ask` answers, `ActionResult.set`). */
  fields: Record<string, unknown>;
  /** BCP-47 tag from the widget, when sent. */
  locale?: string;
}

/** An uploaded file, already verified (size and magic bytes) by the server. */
export interface GuidedFile {
  filename: string;
  mimeType: string;
  size: number;
  data: Uint8Array;
}

/** What an action or file handler returns. Every part is optional. */
export interface ActionResult {
  /** Plain-text bubbles, shown in order. */
  messages?: string[];
  /** Options built at runtime (for example a user's own records). */
  options?: GuidedOption[];
  /** Merged into `ctx.fields`. */
  set?: Record<string, unknown>;
  /** Node to continue at. Default: stay where we are and show the current options. */
  next?: string;
  /** Optional link button shown after the messages. */
  link?: { label: string; url: string };
  /** Optional muted second line shown with the last of `messages` (same meaning as `TextEvent.hint`). */
  hint?: string;
}

/**
 * The fields a `message` node shares with the `options` block it is drawn as. They are taken from
 * the protocol type (not redefined here), so a flow and an LLM tool use the same keys with the same
 * meaning:
 * - `display`: `"list"` (default) is one button per option, `"select"` is a dropdown with its own
 *   Submit button, for a long list. A rendering hint only: the answer, the matching of typed text
 *   and the routing are the same. Other places (WhatsApp, an older widget) ignore it and show the
 *   list. The "choose a menu entry" cards the engine itself shows (a shortlist after a vague
 *   message, the menu button) are always buttons.
 * - `searchable`: adds a search box to a `"select"` dropdown.
 * - `defaultValue`: the pre-selected option value (an array when `multiple`).
 * - `validations`: with `multiple`, `min`/`max` are the fewest and most choices.
 */
type MessageNodeShape = Pick<OptionsBlock, "display" | "searchable" | "defaultValue" | "validations">;

/** The parts every `message` node has, whether it takes one choice or several. */
interface MessageNodeBase<TAuthUser> extends GuidedNodeBase, MessageNodeShape {
  kind: "message";
  text: string | ((ctx: GuidedContext<TAuthUser>) => string | Promise<string>);
  /** Optional muted second line shown with `text` (guidance, an example, a caveat). Plain text. */
  hint?: string;
}

/** Shows text and a list of choices; the user picks one and the flow continues at its `next`. */
export interface MessageNode<TAuthUser = unknown> extends MessageNodeBase<TAuthUser> {
  /** Left out or `false`: one choice, routed by that option's own `next`. */
  multiple?: false;
  options: GuidedOption[] | ((ctx: GuidedContext<TAuthUser>) => GuidedOption[] | Promise<GuidedOption[]>);
}

/**
 * Shows text and a list the user picks several options from, then submits. The picked values are
 * saved as an array in `ctx.fields[save]` (each picked option's `set` is merged as well), and the
 * flow continues at the node's own `next`: a pick of several has no single option to route by, so
 * options here carry no `next`.
 */
export interface MultiMessageNode<TAuthUser = unknown> extends MessageNodeBase<TAuthUser> {
  multiple: true;
  options: MultiOption[] | ((ctx: GuidedContext<TAuthUser>) => MultiOption[] | Promise<MultiOption[]>);
  /** Key in `ctx.fields` the array of picked option values is saved under. */
  save: string;
  /** Node to continue at once the answer is accepted. */
  next: string;
}

/** An option of a `multiple` message node: a normal option without its own destination. */
export type MultiOption = Omit<GuidedOption, "next">;

/** Asks one question; the validated answer is stored in `ctx.fields[save]`. */
export interface AskNode<TAuthUser = unknown> extends GuidedNodeBase {
  kind: "ask";
  prompt: string | ((ctx: GuidedContext<TAuthUser>) => string);
  /**
   * Input shape sent to the widget (`label` defaults to the prompt). It is the `text_input` block
   * itself, so `inputType`, `required`, `defaultValue` and `validations` mean exactly what they do
   * for an LLM tool's text input. The engine re-checks every answer against these rules (never
   * trusting the widget) before `validate` runs.
   */
  input: Omit<TextInputBlock, "kind" | "label"> & { label?: string };
  /** Key in `ctx.fields` the answer is saved under. */
  save: string;
  /** Extra check in your own code: return an error text to re-ask, or `null` to accept. Runs
   *  after the rules in `input.validations` have passed. */
  validate?: (value: string, ctx: GuidedContext<TAuthUser>) => string | null;
  next: string;
}

/**
 * Asks for files. `multiple`, `required` and `validations` (`min`/`max` file count, `maxSizeMB` per
 * file) are the `attachment_request` block's own fields, so they mean the same as in an LLM tool.
 */
export interface AttachNode<TAuthUser = unknown> extends GuidedNodeBase, Pick<AttachmentRequestBlock, "multiple" | "required" | "validations" | "hint"> {
  kind: "attach";
  prompt: string;
  accept: AttachmentAccept;
  /** Ask the widget to merge the images into one file before upload. */
  combine?: ImageCombineOptions;
  /** Offers a skip choice that continues at `next` without files. */
  skip?: { label: string; next: string };
  onFiles: (ctx: GuidedContext<TAuthUser>, files: GuidedFile[]) => Promise<ActionResult>;
}

/**
 * Asks the user to share a location. `required` is the `location_request` block's own field, so
 * it means what it does for an LLM tool. The accepted place is saved as a `LocationAnswer`
 * (`{ latitude, longitude, name?, address? }`) in `ctx.fields[save]`, and the flow continues at
 * `next`.
 *
 * The answer is a real place (coordinates), never typed text: the engine re-checks it against this
 * node's own definition and asks again when it is missing or out of range. With `required: false`
 * the user may skip, and nothing is saved. A visitor who cannot share a location (a desktop
 * browser that refuses it) needs that way out, or a separate `ask` node for an address.
 */
export interface LocateNode<TAuthUser = unknown> extends GuidedNodeBase, Pick<LocationRequestBlock, "required" | "hint"> {
  kind: "locate";
  prompt: string | ((ctx: GuidedContext<TAuthUser>) => string);
  /** Key in `ctx.fields` the shared place is saved under. */
  save: string;
  next: string;
}

/** Runs consumer code and shows the result. Runs only after an explicit user choice or answer. */
export interface ActionNode<TAuthUser = unknown> extends GuidedNodeBase {
  kind: "action";
  run: (ctx: GuidedContext<TAuthUser>) => Promise<ActionResult>;
}

/** Final step of a branch. */
export interface EndNode extends GuidedNodeBase {
  kind: "end";
  text: string;
  /** Optional muted second line shown with `text`. Plain text. */
  hint?: string;
  /** Optional node to offer next (usually the start node). */
  next?: string;
}

/** Reserved for a later phase (human handoff). Not implemented: `validateFlow` rejects it. */
export interface HandoffNode extends GuidedNodeBase {
  kind: "handoff";
}

export type GuidedNode<TAuthUser = unknown> =
  | MessageNode<TAuthUser>
  | MultiMessageNode<TAuthUser>
  | AskNode<TAuthUser>
  | AttachNode<TAuthUser>
  | LocateNode<TAuthUser>
  | ActionNode<TAuthUser>
  | EndNode
  | HandoffNode;

export interface GuidedFlow<TAuthUser = unknown> {
  /** Node id shown when a conversation starts. */
  start: string;
  /** Node id shown when the user's text is not understood. */
  onUnmatched: string;
  /**
   * Shown when an anonymous user reaches a `requiresAuth` node: the explanatory `text` and a
   * link button (`linkLabel` -> `linkUrl`). The node does not run and the conversation state is
   * left untouched, so a later tap or typed message works as before (and the node runs once the
   * user is logged in).
   */
  authRequired?: {
    /** Explanation shown above the login link. */
    text: string;
    /** Label of the login link button. */
    linkLabel: string;
    /** `https:` URL or same-origin path of the login page. */
    linkUrl: string;
    /**
     * Draw the current node's options again under the login prompt (default `true`). Set `false`
     * to offer only the login link: some visitors otherwise ignore the button and keep tapping
     * the menu, getting the prompt (and another copy of the menu) every time. The input box
     * stays usable and the "menu" / "restart" commands still work.
     */
    reshow?: boolean;
    /** Open the login link in a new tab (default `true`); `false` navigates in the same tab. */
    newTab?: boolean;
  };
  nodes: Record<string, GuidedNode<TAuthUser>>;
}
