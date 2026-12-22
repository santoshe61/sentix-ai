import type { GuidedFlow, GuidedOption } from "@sentix-ai/types";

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
 *  - `requiresAuth` used while `flow.authRequired` is missing;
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

    switch (node.kind) {
      case "message": {
        if (typeof node.options === "function") {
          if (!declaresTargets) hasDynamicEdges = true;
          break;
        }
        if (node.options.length === 0) {
          problems.push(`Node "${id}": a message node with static options needs at least one option (it would be a dead end).`);
        }
        checkOptions(id, node.options, problems, checkNext);
        break;
      }
      case "ask":
        if (!node.save) problems.push(`Node "${id}": an ask node needs a non-empty "save" key.`);
        checkNext(id, "next", node.next);
        break;
      case "attach":
        if (!declaresTargets) hasDynamicEdges = true; // onFiles may return ActionResult.next
        if (node.skip) checkNext(id, "skip.next", node.skip.next);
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

/** Per-node option checks shared by static `message` nodes: duplicates and unknown targets. */
function checkOptions(
  nodeId: string,
  options: GuidedOption[],
  problems: string[],
  checkNext: (from: string, what: string, next: string) => void,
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
    checkNext(nodeId, `option "${option.label}"`, option.next);
  }
}

/**
 * Validates a flow and throws one `GuidedFlowError` listing every problem. Run automatically by
 * `createGuidedServer` at startup, and exported so a consumer can also call it in their own
 * tests or CI.
 *
 * @param flow The flow to validate.
 * @throws GuidedFlowError when at least one problem is found.
 */
export function validateFlow<TAuthUser>(flow: GuidedFlow<TAuthUser>): void {
  const problems = collectFlowProblems(flow);
  if (problems.length > 0) throw new GuidedFlowError(problems);
}
