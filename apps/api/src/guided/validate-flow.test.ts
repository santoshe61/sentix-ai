import { test } from "node:test";
import assert from "node:assert/strict";
import type { GuidedFlow } from "@sentix-ai/types";
import { GuidedFlowError, collectFlowProblems, validateFlow } from "./validate-flow.js";

/** A small valid, fully static flow the tests then break one way at a time. */
function goodFlow(): GuidedFlow {
  return {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: {
        kind: "message",
        text: "Hi",
        options: [
          { label: "Billing", value: "billing", next: "billing" },
          { label: "Name", value: "name", next: "ask-name" },
        ],
      },
      billing: { kind: "end", text: "Done", next: "start" },
      "ask-name": { kind: "ask", prompt: "Name?", input: {}, save: "name", next: "billing" },
    },
  };
}

test("validateFlow: a good flow passes", () => {
  assert.doesNotThrow(() => validateFlow(goodFlow()));
});

test("validateFlow: unknown start and onUnmatched are reported", () => {
  const flow = goodFlow();
  flow.start = "nope";
  flow.onUnmatched = "nada";
  const problems = collectFlowProblems(flow);
  assert.ok(problems.some((p) => p.includes('flow.start "nope"')));
  assert.ok(problems.some((p) => p.includes('flow.onUnmatched "nada"')));
});

test("validateFlow: an unknown next id is reported", () => {
  const flow = goodFlow();
  (flow.nodes["billing"] as { next?: string }).next = "ghost";
  assert.ok(collectFlowProblems(flow).some((p) => p.includes('unknown node "ghost"')));
});

test("validateFlow: an unreachable node is reported", () => {
  const flow = goodFlow();
  flow.nodes["orphan"] = { kind: "end", text: "x" };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes('Node "orphan" is unreachable')));
});

test("validateFlow: the unreachable check is skipped when runtime edges exist", () => {
  const flow = goodFlow();
  flow.nodes["orphan"] = { kind: "end", text: "x" };
  flow.nodes["act"] = { kind: "action", run: async () => ({}) };
  assert.equal(collectFlowProblems(flow).filter((p) => p.includes("unreachable")).length, 0);
});

/** A flow whose one action is reached by a menu option and may continue at "billing" or "after". */
function flowWithAction(targets?: string[]): GuidedFlow {
  const flow = goodFlow();
  (flow.nodes["start"] as { options: Array<{ label: string; value: string; next: string }> }).options.push({ label: "Run", value: "run", next: "act" });
  flow.nodes["act"] = { kind: "action", run: async () => ({ next: "after" }), ...(targets ? { targets } : {}) };
  flow.nodes["after"] = { kind: "end", text: "After" };
  return flow;
}

test("validateFlow: an action that declares targets keeps the unreachable check on, and its targets count as edges", () => {
  const flow = flowWithAction(["after"]);
  assert.deepEqual(collectFlowProblems(flow), []);

  flow.nodes["orphan"] = { kind: "end", text: "x" };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes('Node "orphan" is unreachable')));
});

test("validateFlow: without targets the same flow cannot tell and reports nothing", () => {
  const flow = flowWithAction();
  flow.nodes["orphan"] = { kind: "end", text: "x" };
  assert.equal(collectFlowProblems(flow).filter((p) => p.includes("unreachable")).length, 0);
});

test("validateFlow: a typo in targets is reported, and an undeclared sibling still turns the check off", () => {
  const typo = flowWithAction(["afterr"]);
  assert.ok(collectFlowProblems(typo).some((p) => p.includes('Node "act"') && p.includes('unknown node "afterr"')));

  const mixed = flowWithAction(["after"]);
  mixed.nodes["other"] = { kind: "action", run: async () => ({}) };
  mixed.nodes["orphan"] = { kind: "end", text: "x" };
  assert.equal(collectFlowProblems(mixed).filter((p) => p.includes("unreachable")).length, 0);
});

test("validateFlow: function options and attach nodes can declare targets too", () => {
  const flow = goodFlow();
  flow.nodes["start"] = {
    kind: "message",
    text: "Hi",
    options: async () => [{ label: "Billing", value: "billing", next: "billing" }],
    targets: ["billing", "ask-name"],
  };
  flow.nodes["upload"] = { kind: "attach", prompt: "Files", accept: "image", onFiles: async () => ({ next: "billing" }), targets: ["billing"] };
  flow.nodes["ask-name"] = { kind: "ask", prompt: "Name?", input: {}, save: "name", next: "upload" };
  assert.deepEqual(collectFlowProblems(flow), []);
});

test("validateFlow: a static message node with no options is a dead end", () => {
  const flow = goodFlow();
  flow.nodes["start"] = { kind: "message", text: "Hi", options: [] };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes("dead end")));
});

test("validateFlow: a function-valued option list is not flagged as empty", () => {
  const flow = goodFlow();
  flow.nodes["start"] = { kind: "message", text: "Hi", options: async () => [] };
  assert.equal(collectFlowProblems(flow).filter((p) => p.includes("dead end")).length, 0);
});

test("validateFlow: duplicate labels and values are reported case-insensitively", () => {
  const flow = goodFlow();
  flow.nodes["start"] = {
    kind: "message",
    text: "Hi",
    options: [
      { label: "Billing", value: "a", next: "billing" },
      { label: "billing", value: "A", next: "billing" },
    ],
  };
  const problems = collectFlowProblems(flow);
  assert.ok(problems.some((p) => p.includes("duplicate option label")));
  assert.ok(problems.some((p) => p.includes("duplicate option value")));
});

test("validateFlow: handoff nodes are rejected", () => {
  const flow = goodFlow();
  flow.nodes["human"] = { kind: "handoff" };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes("handoff")));
});

test("validateFlow: requiresAuth without flow.authRequired is reported", () => {
  const flow = goodFlow();
  flow.nodes["billing"] = { kind: "end", text: "Done", requiresAuth: true };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes("authRequired")));
});

test("validateFlow: a valid authRequired (with reshow / newTab) passes", () => {
  const flow = goodFlow();
  flow.nodes["billing"] = { kind: "end", text: "Done", requiresAuth: true };
  flow.authRequired = { text: "Log in", linkLabel: "Log in", linkUrl: "/login", reshow: false, newTab: false };
  assert.deepEqual(collectFlowProblems(flow), []);
});

test("validateFlow: authRequired.reshow / newTab must be booleans, the link must be valid", () => {
  const flow = goodFlow();
  const bad = { text: "Log in", linkLabel: "Log in", linkUrl: "/login", reshow: "false", newTab: 0 };
  flow.authRequired = bad as unknown as NonNullable<GuidedFlow["authRequired"]>;
  const problems = collectFlowProblems(flow);
  assert.ok(problems.some((p) => p.includes("authRequired.reshow")));
  assert.ok(problems.some((p) => p.includes("authRequired.newTab")));

  flow.authRequired = { text: "Log in", linkLabel: "", linkUrl: "" };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes("linkLabel")));
});

test("validateFlow: throws one error listing every problem", () => {
  const flow = goodFlow();
  flow.start = "nope";
  flow.nodes["human"] = { kind: "handoff" };
  try {
    validateFlow(flow);
    assert.fail("expected a throw");
  } catch (error) {
    assert.ok(error instanceof GuidedFlowError);
    assert.ok(error.problems.length >= 2);
    assert.ok(error.message.includes("nope") && error.message.includes("handoff"));
  }
});

// ---------------------------------------------------------------------------------------------
// Shared input fields on nodes
// ---------------------------------------------------------------------------------------------

/** A valid two-node flow; each test swaps one node for the case it checks. */
function flowWith(node: GuidedFlow["nodes"][string]): GuidedFlow {
  return {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: { kind: "message", text: "Hi", options: [{ label: "Go", value: "go", next: "n" }] },
      n: node,
      end: { kind: "end", text: "Bye" },
    },
  };
}

test("validateFlow: a message node accepts display select, searchable, a default and validations", () => {
  const flow = flowWith({
    kind: "message",
    text: "City?",
    display: "select",
    searchable: true,
    defaultValue: "a",
    options: [{ label: "A", value: "a", next: "end" }],
  });
  assert.deepEqual(collectFlowProblems(flow).filter((p) => !p.includes("unreachable")), []);
});

test("validateFlow: searchable without display select, and a default that is not an option, are reported", () => {
  const flow = flowWith({
    kind: "message",
    text: "City?",
    searchable: true,
    defaultValue: "zzz",
    options: [{ label: "A", value: "a", next: "end" }],
  });
  const problems = collectFlowProblems(flow);
  assert.ok(problems.some((p) => p.includes('searchable only applies with display "select"')));
  assert.ok(problems.some((p) => p.includes("options is not valid")));
});

test("validateFlow: a multiple message node needs save and next, and its options need no next", () => {
  const good = flowWith({
    kind: "message",
    text: "Pick",
    multiple: true,
    save: "picked",
    next: "end",
    options: [{ label: "A", value: "a" }, { label: "B", value: "b" }],
  });
  assert.deepEqual(collectFlowProblems(good), []);

  const bad = flowWith({
    kind: "message",
    text: "Pick",
    multiple: true,
    save: "",
    next: "nowhere",
    options: [{ label: "A", value: "a" }],
  });
  const problems = collectFlowProblems(bad);
  assert.ok(problems.some((p) => p.includes('needs a non-empty "save" key')));
  assert.ok(problems.some((p) => p.includes('unknown node "nowhere"')));
});

test("validateFlow: ask input and attach validations go through the protocol's own shape guard", () => {
  const ask = (input: Record<string, unknown>) => flowWith({ kind: "ask", prompt: "Q", input: input as never, save: "q", next: "end" });
  assert.deepEqual(collectFlowProblems(ask({ validations: { pattern: "[0-9]+", maxLength: 6 }, required: false })), []);
  assert.ok(collectFlowProblems(ask({ validations: { pattern: "([" } })).some((p) => p.includes("input is not valid")));
  // The old flat keys are refused, with a pointer to where they went.
  assert.ok(collectFlowProblems(ask({ maxLength: 6 })).some((p) => p.includes("validations")));

  const attach = (extra: Record<string, unknown>) =>
    flowWith({ kind: "attach", prompt: "Photos", accept: "image", onFiles: async () => ({}), targets: ["end"], ...extra } as never);
  assert.deepEqual(collectFlowProblems(attach({ multiple: true, validations: { max: 3, maxSizeMB: 5 } })), []);
  assert.ok(collectFlowProblems(attach({ maxFiles: 3 })).some((p) => p.includes('"maxFiles" was removed, use validations.max')));
  assert.ok(collectFlowProblems(attach({ maxSizeMB: 5 })).some((p) => p.includes('"maxSizeMB" was removed, use validations.maxSizeMB')));
});

test("validateFlow: a locate node needs a save key and a real next, and its edge counts", () => {
  const locate = (extra: Record<string, unknown>) =>
    flowWith({ kind: "locate", prompt: "Where?", save: "place", next: "end", ...extra } as never);
  assert.deepEqual(collectFlowProblems(locate({})), []);
  assert.deepEqual(collectFlowProblems(locate({ required: false })), []);
  assert.ok(collectFlowProblems(locate({ save: "" })).some((p) => p.includes("needs a non-empty \"save\" key")));
  assert.ok(collectFlowProblems(locate({ next: "nowhere" })).some((p) => p.includes('unknown node "nowhere"')));
  assert.ok(collectFlowProblems(locate({ required: "yes" })).some((p) => p.includes("location request is not valid")));
});

test("validateFlow: a hint must be a string, on a node and inside an ask input", () => {
  const flow = goodFlow();
  const start = flow.nodes["start"];
  if (start.kind === "message") start.hint = "Pick one";
  assert.deepEqual(collectFlowProblems(flow), []);

  (flow.nodes["billing"] as { hint?: unknown }).hint = 5;
  const ask = flow.nodes["ask-name"];
  if (ask.kind === "ask") (ask.input as { hint?: unknown }).hint = 7;
  const problems = collectFlowProblems(flow);
  assert.ok(problems.some((p) => p.includes('"billing"') && p.includes("hint")));
  assert.ok(problems.some((p) => p.includes('"ask-name"')));
});

test("validateFlow: an ask default that fails the input's own rules is reported", () => {
  const flow = goodFlow();
  flow.nodes["ask-name"] = {
    kind: "ask",
    prompt: "Pincode?",
    input: { validations: { pattern: "[0-9]{6}" }, defaultValue: "12" },
    save: "pin",
    next: "billing",
  };
  assert.ok(collectFlowProblems(flow).some((p) => p.includes('"ask-name"')));
  (flow.nodes["ask-name"] as { input: { defaultValue: string } }).input.defaultValue = "560001";
  assert.deepEqual(collectFlowProblems(flow), []);
});

test("validateFlow: a hint may be a function of the turn's context on message, end, attach and locate nodes", () => {
  const hint = (ctx: { locale?: string }) => (ctx.locale === "hi" ? "संकेत" : "Hint");
  const flow: GuidedFlow = {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: {
        kind: "message",
        text: "Hi",
        hint,
        options: [
          { label: "Photos", value: "photos", next: "photos" },
          { label: "Place", value: "place", next: "place" },
          { label: "Bye", value: "bye", next: "bye" },
        ],
      },
      photos: { kind: "attach", prompt: "Photos", hint, accept: "image", onFiles: async () => ({ next: "start" }) },
      place: { kind: "locate", prompt: "Where?", hint, save: "place", next: "start" },
      bye: { kind: "end", text: "Bye", hint },
    },
  };
  assert.deepEqual(collectFlowProblems(flow), []);
  assert.doesNotThrow(() => validateFlow(flow));
});

test("validateFlow: a hint that is neither a string nor a function is still refused, and the message says so", () => {
  const flow = goodFlow();
  (flow.nodes["billing"] as { hint?: unknown }).hint = 5;
  const problems = collectFlowProblems(flow);
  assert.ok(problems.some((p) => p.includes('"billing"') && p.includes("hint must be a string or a function")));
});

test("validateFlow: every Localizable field may be a function (the whole flow loads at boot)", () => {
  const text = (): string => "x";
  const flow: GuidedFlow = {
    start: "start",
    onUnmatched: "start",
    authRequired: { text, linkLabel: text, linkUrl: "/login" },
    nodes: {
      start: {
        kind: "message",
        text,
        hint: text,
        media: async () => [],
        options: [
          { label: "a", value: "a", next: "photos" },
          { label: "b", value: "b", next: "name" },
          { label: "c", value: "c", next: "place" },
          { label: "d", value: "d", next: "bye" },
          { label: "e", value: "e", next: "orders" },
        ],
      },
      photos: { kind: "attach", prompt: text, hint: text, accept: "image", skip: { label: text, next: "start" }, onFiles: async () => ({ next: "start" }) },
      name: { kind: "ask", prompt: text, input: async () => ({}), save: "n", next: "start" },
      place: { kind: "locate", prompt: text, hint: text, save: "p", next: "start" },
      orders: { kind: "message", requiresAuth: true, text: "Orders", options: [{ label: "Home", value: "h", next: "start" }] },
      bye: { kind: "end", text, hint: text },
    },
  };
  assert.deepEqual(collectFlowProblems(flow), []);
});
