import type { AttachmentAccept, ImageCombineOptions, TextInputBlock } from "@sentix-ai/protocol";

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
}

/** Shows text and a list of choices. */
export interface MessageNode<TAuthUser = unknown> extends GuidedNodeBase {
  kind: "message";
  text: string | ((ctx: GuidedContext<TAuthUser>) => string | Promise<string>);
  options: GuidedOption[] | ((ctx: GuidedContext<TAuthUser>) => GuidedOption[] | Promise<GuidedOption[]>);
}

/** Asks one question; the validated answer is stored in `ctx.fields[save]`. */
export interface AskNode<TAuthUser = unknown> extends GuidedNodeBase {
  kind: "ask";
  prompt: string | ((ctx: GuidedContext<TAuthUser>) => string);
  /** Input shape sent to the widget (`label` defaults to the prompt). */
  input: Omit<TextInputBlock, "kind" | "label"> & { label?: string };
  /** Key in `ctx.fields` the answer is saved under. */
  save: string;
  /** Return an error text to re-ask, or `null` to accept. Client-side hints are never trusted. */
  validate?: (value: string, ctx: GuidedContext<TAuthUser>) => string | null;
  next: string;
}

/** Asks for files. */
export interface AttachNode<TAuthUser = unknown> extends GuidedNodeBase {
  kind: "attach";
  prompt: string;
  accept: AttachmentAccept;
  maxFiles?: number;
  maxSizeMB?: number;
  /** Ask the widget to merge the images into one file before upload. */
  combine?: ImageCombineOptions;
  /** Offers a skip choice that continues at `next` without files. */
  skip?: { label: string; next: string };
  onFiles: (ctx: GuidedContext<TAuthUser>, files: GuidedFile[]) => Promise<ActionResult>;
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
  /** Optional node to offer next (usually the start node). */
  next?: string;
}

/** Reserved for a later phase (human handoff). Not implemented: `validateFlow` rejects it. */
export interface HandoffNode extends GuidedNodeBase {
  kind: "handoff";
}

export type GuidedNode<TAuthUser = unknown> =
  | MessageNode<TAuthUser>
  | AskNode<TAuthUser>
  | AttachNode<TAuthUser>
  | ActionNode<TAuthUser>
  | EndNode
  | HandoffNode;

export interface GuidedFlow<TAuthUser = unknown> {
  /** Node id shown when a conversation starts. */
  start: string;
  /** Node id shown when the user's text is not understood. */
  onUnmatched: string;
  /** Shown when an anonymous user reaches a `requiresAuth` node. */
  authRequired?: { text: string; linkLabel: string; linkUrl: string };
  nodes: Record<string, GuidedNode<TAuthUser>>;
}
