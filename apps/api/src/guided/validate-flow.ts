import { MAX_MEDIA_PER_RESULT, isUiBlock } from "@sentix-ai/protocol";
import type { GuidedFlow, GuidedOption, MultiOption } from "@sentix-ai/types";

/**
 * Thrown by `validateFlow`. `problems` holds every issue found (not just the first) so an author
 * fixes a broken flow in one pass instead of one error per restart.
 */
export class GuidedFlowError extends Error {
  /** One human-readable line per problem. */
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`Invalid guided flow (${problems.length} problem${problems.length === 1 ? "" : "s"}):\n- ${problems.join("\n- ")}`);
    this.name = "GuidedFlowError";
    this.problems = problems;
  }
}

/**
 * Finds every structural problem in a flow without throwing. Checks:
 *  - `start` and `onUnmatched` exist;
 *  - every static `next` (option, `ask`, `attach.skip`, `end`) points at an existing node;
 *  - `handoff` nodes are rejected (reserved, not implemented);
 *  - a node with no way forward: a `message` node with a static, empty option list;
 *  - duplicate option labels or values within one node, compared case-insensitively because a
 *    tapped option comes back as its label (a duplicate label would be ambiguous);
 *  - `hint` (optional muted line) on a node or an `ask` input that is neither a string nor (on a node) a function;
 *  - `requiresAuth` used while `flow.authRequired` is missing, and `authRequired` itself: `reshow` /
 *    `newTab` must be booleans and the login link must be a valid `link_button`;
 *  - the shared input keys, checked with the protocol's own `isUiBlock` so a flow can never hold a
 *    block the widget or gateway would refuse: `display`, `searchable` (only with `display:
 *    "select"`), `required`, `defaultValue` (must be an offered value), `validations` (typed keys,
 *    a pattern that compiles) on `message`, `ask` and `attach` nodes, and the removed `maxFiles` /
 *    `maxSizeMB` keys of `attach`, reported with where they moved;
 *  - a `multiple` message node needs `save` and `next` (its options carry no `next` of their own);
 *  - unreachable nodes, see the caveat below.
 *
 * Reachability caveat: edges produced at runtime (function-valued `options`, `action.run`,
 * `attach.onFiles`) cannot be inspected. A node that lists them in `targets` is trusted: each
 * listed id must exist and counts as an edge. When the flow has any code-driven node WITHOUT
 * `targets`, a node that no visible edge reaches may still be targeted dynamically, so the
 * unreachable check is skipped rather than reporting false problems. A flow made only of static
 * nodes, or whose code-driven nodes all declare `targets`, gets the full check.
 *
 * @param flow The flow to check.
 * @returns A list of problems; empty when the flow is valid.
 */
export function collectFlowProblems<TAuthUser>(flow: GuidedFlow<TAuthUser>): string[] {
  const problems: string[] = [];
  const nodes = flow.nodes ?? {};
  const has = (id: string): boolean => Object.prototype.hasOwnProperty.call(nodes, id);

  if (!has(flow.start)) problems.push(`flow.start "${flow.start}" is not a node id.`);
  if (!has(flow.onUnmatched)) problems.push(`flow.onUnmatched "${flow.onUnmatched}" is not a node id.`);

  // Edges we can see without running consumer code: source node id -> target ids.
  const edges = new Map<string, string[]>();
  // True when some code-driven node (function options, an action, a file handler) did not declare
  // where it may lead via `targets`, so the reachability check cannot be trusted.
  let hasDynamicEdges = false;
  let needsAuthText = false;

  const checkNext = (from: string, what: string, next: string): void => {
    if (!has(next)) problems.push(`Node "${from}": ${what} points at unknown node "${next}".`);
    else edges.get(from)?.push(next);
  };

  for (const [id, node] of Object.entries(nodes)) {
    edges.set(id, []);
    if (node.requiresAuth) needsAuthText = true;

    // Declared runtime targets: each must exist, and each counts as an edge.
    if (node.targets !== undefined) {
      if (!Array.isArray(node.targets)) problems.push(`Node "${id}": targets must be a list of node ids.`);
      else for (const target of node.targets) checkNext(id, "targets entry", target);
    }
    const declaresTargets = Array.isArray(node.targets);

    // `hint` (message, end, attach, locate) is a plain muted line: a string, or a function of the
    // turn's context (`Localizable`, which runs per turn and so cannot be checked here). Anything
    // else would reach the widget as a broken card. (`ask` carries it in `input.hint`, checked as a block.)
    const nodeHint = (node as { hint?: unknown }).hint;
    if (nodeHint !== undefined && typeof nodeHint !== "string" && typeof nodeHint !== "function") {
      problems.push(`Node "${id}": hint must be a string or a function returning one.`);
    }

    switch (node.kind) {
      case "message": {
        if (node.display !== undefined && node.display !== "list" && node.display !== "select") {
          problems.push(`Node "${id}": display must be "list" or "select".`);
        }
        if (node.searchable !== undefined && node.display !== "select") {
          problems.push(`Node "${id}": searchable only applies with display "select".`);
        }
        // Media declared as a plain array is checked now; a function is checked when it runs (a bad
        // block is then replaced by its fallback text at render time).
        if (Array.isArray(node.media)) {
          if (node.media.length > MAX_MEDIA_PER_RESULT) problems.push(`Node "${id}": at most ${MAX_MEDIA_PER_RESULT} media blocks per node.`);
          node.media.forEach((block, index) => {
            if (!isUiBlock({ ...block, kind: "media" })) problems.push(`Node "${id}": media[${index}] needs type "image" or "video" and an https url without credentials (captions up to 300 characters).`);
          });
        } else if (node.media !== undefined && typeof node.media !== "function") {
          problems.push(`Node "${id}": media must be an array of media blocks or a function returning one.`);
        }
        // `multiple` makes the node one answer to the whole card: it saves the picked values and
        // continues at its own `next`, so its options carry no destination.
        const multiple = node.multiple === true;
        if (multiple) {
          if (!node.save) problems.push(`Node "${id}": a multiple message node needs a non-empty "save" key.`);
          if (typeof node.next !== "string") problems.push(`Node "${id}": a multiple message node needs a "next" node id.`);
          else checkNext(id, "next", node.next);
        }
        if (typeof node.options === "function") {
          if (!declaresTargets) hasDynamicEdges = true;
          break;
        }
        if (node.options.length === 0) {
          problems.push(`Node "${id}": a message node with static options needs at least one option (it would be a dead end).`);
        }
        checkOptions(id, node.options, problems, checkNext, multiple);
        // The display fields are the `options` block's own, so the protocol's shape guard decides
        // whether `validations` and `defaultValue` are well formed (and a default is an offered
        // value), the same rule an LLM tool's options block is held to.
        checkBlock(id, "options", { kind: "options", label: id, options: node.options, multiple, defaultValue: node.defaultValue, validations: node.validations }, problems);
        break;
      }
      case "ask":
        if (!node.save) problems.push(`Node "${id}": an ask node needs a non-empty "save" key.`);
        checkNext(id, "next", node.next);
        // `input` is a `text_input` block: the protocol's guard checks `required`, `defaultValue`
        // and `validations`, and refuses the old flat `min`/`max`/`pattern` keys.
        // A function form cannot be checked at boot (it runs per turn); only a static one is.
        if (typeof node.input !== "function") checkBlock(id, "input", { ...node.input, kind: "text_input", label: node.input?.label ?? id }, problems);
        break;
      case "attach":
        if (!declaresTargets) hasDynamicEdges = true; // onFiles may return ActionResult.next
        if (node.skip) checkNext(id, "skip.next", node.skip.next);
        // Text that is a function runs per turn, so only a string is checked here.
        checkBlock(id, "file request", { kind: "attachment_request", label: typeof node.prompt === "string" ? node.prompt : id, accept: node.accept, multiple: node.multiple, required: node.required, validations: node.validations, hint: typeof node.hint === "string" ? node.hint : undefined }, problems);
        for (const legacy of ["maxFiles", "maxSizeMB"]) {
          if ((node as unknown as Record<string, unknown>)[legacy] !== undefined) {
            problems.push(`Node "${id}": "${legacy}" was removed, use validations.${legacy === "maxFiles" ? "max" : "maxSizeMB"}.`);
          }
        }
        break;
      case "locate":
        if (!node.save) problems.push(`Node "${id}": a locate node needs a non-empty "save" key.`);
        checkNext(id, "next", node.next);
        // The block it shows is a `location_request`: the protocol's guard checks `required`.
        checkBlock(id, "location request", { kind: "location_request", label: typeof node.prompt === "string" ? node.prompt : id, required: node.required, hint: typeof node.hint === "string" ? node.hint : undefined }, problems);
        break;
      case "action":
        if (!declaresTargets) hasDynamicEdges = true; // run may return ActionResult.next / options
        break;
      case "end":
        if (node.next !== undefined) checkNext(id, "next", node.next);
        break;
      case "handoff":
        problems.push(`Node "${id}": "handoff" nodes are reserved and not implemented yet.`);
        break;
      default: {
        const unknownKind = (node as { kind?: unknown }).kind;
        problems.push(`Node "${id}": unknown node kind "${String(unknownKind)}".`);
      }
    }
  }

  if (needsAuthText && !flow.authRequired) {
    problems.push(`Some nodes set requiresAuth but flow.authRequired (text, linkLabel, linkUrl) is missing.`);
  }

  if (flow.authRequired) {
    const auth = flow.authRequired;
    // `reshow` and `newTab` are plain on/off switches; a string like "false" would be truthy.
    for (const key of ["reshow", "newTab"] as const) {
      if (auth[key] !== undefined && typeof auth[key] !== "boolean") {
        problems.push(`flow.authRequired.${key} must be a boolean when set.`);
      }
    }
    // The login link goes through the same guard as every other block, so an unsafe or empty URL
    // is caught here instead of being refused (and dropped) at runtime.
    // A `linkLabel` function runs per turn, so a placeholder stands in for it here; the URL is always checked.
    const link = { kind: "link_button", label: typeof auth.linkLabel === "string" ? auth.linkLabel : "login", url: auth.linkUrl };
    if (!isUiBlock(link)) {
      problems.push(`flow.authRequired needs a non-empty text label (linkLabel) and url (linkUrl).`);
    }
  }

  if (!hasDynamicEdges && has(flow.start)) {
    // Plain breadth-first walk over the static edges from the two entry points.
    const seen = new Set<string>();
    const queue = [flow.start, ...(has(flow.onUnmatched) ? [flow.onUnmatched] : [])];
    while (queue.length > 0) {
      const id = queue.shift() as string;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of edges.get(id) ?? []) queue.push(next);
    }
    for (const id of Object.keys(nodes)) {
      if (!seen.has(id)) problems.push(`Node "${id}" is unreachable from flow.start or flow.onUnmatched.`);
    }
  }

  return problems;
}

/**
 * Per-node option checks shared by static `message` nodes: duplicates and unknown targets.
 * @param multiple True for a `multiple` node, whose options have no destination of their own.
 */
function checkOptions(
  nodeId: string,
  options: Array<GuidedOption | MultiOption>,
  problems: string[],
  checkNext: (from: string, what: string, next: string) => void,
  multiple: boolean,
): void {
  const labels = new Set<string>();
  const values = new Set<string>();
  for (const option of options) {
    const label = option.label.trim().toLowerCase();
    const value = option.value.trim().toLowerCase();
    if (labels.has(label)) problems.push(`Node "${nodeId}": duplicate option label "${option.label}".`);
    if (values.has(value)) problems.push(`Node "${nodeId}": duplicate option value "${option.value}".`);
    labels.add(label);
    values.add(value);
    if (!multiple) checkNext(nodeId, `option "${option.label}"`, (option as GuidedOption).next);
  }
}

/**
 * Asks the protocol's own shape guard whether the block a node would send is well formed. Reusing
 * `isUiBlock` (instead of re-checking each field here) keeps a flow node and an LLM tool's block
 * held to one rule.
 */
function checkBlock(nodeId: string, what: string, block: Record<string, unknown>, problems: string[]): void {
  // Undefined fields are dropped first: a node that simply leaves `required` out must not be
  // read as having set it to something.
  const clean = Object.fromEntries(Object.entries(block).filter(([, v]) => v !== undefined));
  if (!isUiBlock(clean)) {
    problems.push(`Node "${nodeId}": its ${what} is not valid (check required, defaultValue and validations; min/max/pattern now live inside validations).`);
  }
}

/**
 * Validates a flow and throws one `GuidedFlowError` listing every problem. Run automatically by
 * `createSentixGuidedServer` at startup, and exported so a consumer can also call it in their own
 * tests or CI.
 *
 * @param flow The flow to validate.
 * @throws GuidedFlowError when at least one problem is found.
 */
export function validateFlow<TAuthUser>(flow: GuidedFlow<TAuthUser>): void {
  const problems = collectFlowProblems(flow);
  if (problems.length > 0) throw new GuidedFlowError(problems);
}
