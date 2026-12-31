import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDED_START_VALUE, type ChatEvent, type OptionsBlock } from "@sentix-ai/protocol";
import type { GreetingRule, GuidedStringsResolver, GuidedFile, GuidedFlow, GuidedStepEventPayload, IntentMatcher, Store } from "@sentix-ai/types";
import { GUIDED_MENU_VALUE, GUIDED_SKIP_VALUE, GuidedEngine, deriveUserBindingKey, type GuidedTurnInput } from "./engine.js";
import { createBuiltinMatcher } from "./matcher.js";
import { resolveGuidedStrings } from "./strings.js";

interface TestUser {
  id: string;
}

/** Minimal in-memory `Store` that also records the TTL each `set` used and lets a test expire a key. */
class TestStore implements Store {
  readonly data = new Map<string, unknown>();
  readonly ttls = new Map<string, number | undefined>();
  async get(key: string): Promise<unknown> {
    return this.data.get(key);
  }
  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    this.data.set(key, value);
    this.ttls.set(key, ttlSeconds);
  }
  async incr(key: string): Promise<number> {
    const next = ((this.data.get(key) as number | undefined) ?? 0) + 1;
    this.data.set(key, next);
    return next;
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}

/** Counters and hooks the flow below reports into, so tests can see what actually ran. */
interface Probe {
  reportRuns: number;
  boomRuns: number;
  filesSeen: GuidedFile[][];
  fieldsSeenByReport: Record<string, unknown>[];
  gate?: Promise<void>;
}

function makeFlow(probe: Probe): GuidedFlow<TestUser> {
  return {
    start: "start",
    onUnmatched: "start",
    authRequired: { text: "Please log in first.", linkLabel: "Log in", linkUrl: "https://example.com/login" },
    nodes: {
      start: {
        kind: "message",
        text: "How can I help?",
        options: [
          { label: "Billing", value: "billing", description: "Invoices and payments", next: "billing", phrases: ["invoice"] },
          { label: "My account", value: "account", next: "account" },
          { label: "Send report", value: "report", next: "report" },
          { label: "Break things", value: "boom", next: "boom" },
          { label: "Tell us your name", value: "name", next: "ask-name" },
          { label: "Send photos", value: "photos", next: "photos" },
          { label: "My orders", value: "orders", next: "orders" },
        ],
      },
      billing: { kind: "end", text: "That is all about billing." },
      account: {
        kind: "message",
        text: "Your account",
        requiresAuth: true,
        options: [{ label: "Home", value: "home", next: "start" }],
      },
      report: {
        kind: "action",
        run: async (ctx) => {
          probe.reportRuns++;
          probe.fieldsSeenByReport.push({ ...ctx.fields });
          if (probe.gate) await probe.gate;
          return { messages: ["Report sent."] };
        },
      },
      boom: {
        kind: "action",
        run: async (ctx) => {
          probe.boomRuns++;
          ctx.fields["half"] = "written";
          throw new Error("secret database password is hunter2");
        },
      },
      "ask-name": {
        kind: "ask",
        prompt: "What is your name?",
        input: { inputType: "text" },
        save: "name",
        validate: (value) => (value.length < 3 ? "Please give at least 3 letters." : null),
        next: "report",
      },
      photos: {
        kind: "attach",
        prompt: "Send up to 2 photos",
        accept: "image",
        validations: { max: 2, maxSizeMB: 1 },
        combine: { maxFiles: 2, format: "webp" },
        skip: { label: "Skip photos", next: "billing" },
        onFiles: async (_ctx, files) => {
          probe.filesSeen.push(files);
          return { messages: [`Got ${files.length} file(s).`], next: "billing" };
        },
      },
      orders: {
        kind: "action",
        requiresAuth: true,
        run: async () => ({
          messages: ["Here are your orders."],
          options: [
            { label: "Order 1001", value: "o1", next: "billing" },
            { label: "Order 1002", value: "o2", next: "billing" },
          ],
        }),
      },
    },
  };
}

interface Harness {
  engine: GuidedEngine<TestUser>;
  store: TestStore;
  probe: Probe;
  steps: GuidedStepEventPayload[];
  turn: (input: Partial<GuidedTurnInput<TestUser>> & { text?: string }) => Promise<ChatEvent[]>;
}

function harness(options: { matchIntent?: IntentMatcher; flow?: GuidedFlow<TestUser>; greetings?: GreetingRule[]; stringsResolver?: GuidedStringsResolver<TestUser>; commands?: string[] } = {}): Harness {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const store = new TestStore();
  const steps: GuidedStepEventPayload[] = [];
  const engine = new GuidedEngine<TestUser>({
    flow: options.flow ?? makeFlow(probe),
    store,
    strings: resolveGuidedStrings(),
    greetings: options.greetings,
    stringsResolver: options.stringsResolver,
    commands: options.commands,
    matchIntent: options.matchIntent ?? createBuiltinMatcher(),
    conversationTtlSeconds: 1800,
    onStep: (step) => steps.push(step),
  });
  let turnCounter = 0;
  const turn: Harness["turn"] = async (input) => {
    const events: ChatEvent[] = [];
    await engine.handleTurn(
      { conversationId: "c1", turnId: `t${++turnCounter}`, text: "", ...input },
      (event) => events.push(event),
    );
    return events;
  };
  return { engine, store, probe, steps, turn };
}

/** The first options card in a turn's events, if any. */
function optionsOf(events: ChatEvent[]): OptionsBlock | undefined {
  for (const event of events) if (event.type === "ui" && event.block.kind === "options") return event.block as OptionsBlock;
  return undefined;
}
function texts(events: ChatEvent[]): string[] {
  return events.flatMap((e) => (e.type === "text" ? [e.content] : []));
}
function lastStep(h: Harness): GuidedStepEventPayload {
  return h.steps[h.steps.length - 1];
}

test("start request shows the start node with descriptions, then done", async () => {
  const h = harness();
  const events = await h.turn({ selectionValue: GUIDED_START_VALUE });
  assert.deepEqual(texts(events), ["How can I help?"]);
  const block = optionsOf(events);
  assert.equal(block?.options[0].description, "Invoices and payments");
  assert.equal(events[events.length - 1].type, "done");
  assert.equal(lastStep(h).nodeId, "start");
  assert.equal(lastStep(h).matchedBy, "selection");
});

test("step 1: a tapped value routes to that option's node", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ selectionValue: "billing", text: "Billing" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "selection");
  assert.equal(lastStep(h).nodeId, "billing");
});

test("step 2: typing a label (any case) or value routes there", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "  bIlLiNg " });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "label");
});

test("a stale selection value falls through to the text steps", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ selectionValue: "gone", text: "Billing" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "label");
});

test("step 3: global commands return to the start and forget fields", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "name" });
  await h.turn({ text: "Alice" }); // saves name, runs report
  assert.equal((h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields["name"], "Alice");
  const events = await h.turn({ text: "Start over" });
  assert.deepEqual(texts(events), ["How can I help?"]);
  assert.equal(lastStep(h).matchedBy, "command");
  assert.deepEqual((h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields, {});
});

test("step 4: a configured phrase routes by intent", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "I have a question about an invoice" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "phrase");
});

test("step 4: a typo routes by fuzzy intent", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "biling" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "fuzzy");
});

test("step 4: from a deeper node, text can still jump to a root entry", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "billing" }); // end node, offers only the menu button
  const events = await h.turn({ text: "invoice" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "phrase");
});

test("step 5: unmatched text shows the fallback and the menu again", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "what is the weather" });
  assert.match(texts(events)[0], /couldn't get that/);
  assert.equal(optionsOf(events)?.options.length, 7);
  assert.equal(lastStep(h).matchedBy, "none");
});

test("a first message in a brand-new conversation is interpreted against the start menu", async () => {
  const h = harness();
  const events = await h.turn({ text: "billing" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(h).matchedBy, "label");
});

test("a first message nobody understood gets the welcome and menu, with no apology and no guess list", async () => {
  const h = harness();
  const events = await h.turn({ text: "hello there, anyone around?" });
  assert.deepEqual(texts(events), ["How can I help?"], "only the welcome, no 'Sorry, I couldn't get that'");
  assert.ok(optionsOf(events), "the menu is shown");
  assert.equal(lastStep(h).matchedBy, "none");
  assert.equal(lastStep(h).nodeId, "start");

  // A partly understood first message also gets the menu rather than a guess list.
  const partial = harness();
  const partialEvents = await partial.turn({ text: "I have a question about my billing history for last year" });
  assert.ok(!texts(partialEvents).some((t) => /not sure I understood|Sorry/.test(t)));

  // From the second message on, the apology applies as before.
  const second = await h.turn({ text: "zzzz qqqq" });
  assert.match(texts(second)[0], /Sorry, I couldn't get that/);
});

test("greetings: a first-message greeting is answered in kind, then the welcome and menu", async () => {
  for (const [typed, reply] of [["Hii", "Hi!"], ["hello", "Hello!"], ["Good Morning", "Good morning!"], ["gud evening", "Good evening!"]]) {
    const h = harness();
    const events = await h.turn({ text: typed });
    assert.deepEqual(texts(events), [reply, "How can I help?"], typed);
    assert.ok(optionsOf(events), "the menu follows");
    assert.equal(lastStep(h).nodeId, "start");
  }
});

test("greetings: a server-configured greeting and a built-in native one are answered in kind", async () => {
  const configured = harness({ greetings: [{ pattern: /^bonjour$/, canonical: "Bonjour" }] });
  assert.deepEqual(texts(await configured.turn({ text: "Bonjour!" })), ["Bonjour!", "How can I help?"]);
  const native = harness();
  assert.deepEqual(texts(await native.turn({ text: "नमस्ते" })), ["नमस्ते!", "How can I help?"]);
});

test("greetings: mid-conversation a greeting keeps the user's place and reshows their options", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "account", authUser: { id: "u1" } });
  const events = await h.turn({ text: "hi", authUser: { id: "u1" } });
  assert.deepEqual(texts(events), ["Hi!"]);
  assert.ok(optionsOf(events));
  assert.equal(lastStep(h).nodeId, "account", "no restart");
});

test("greetings: a real sentence that starts with a greeting is not treated as one", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "hello, I lost my parcel today qqq" });
  assert.match(texts(events)[0], /Sorry, I couldn't get that/);
});

test("greetings: a menu entry that claims 'hello' keeps priority, and an ask answer is never a greeting", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  flow.nodes["start"] = {
    kind: "message",
    text: "Menu",
    options: [{ label: "Talk to sales", value: "sales", next: "billing", phrases: ["hello"] }],
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  assert.deepEqual(texts(await h.turn({ text: "hello" })), ["That is all about billing."]);

  const asking = harness();
  await asking.turn({ selectionValue: GUIDED_START_VALUE });
  await asking.turn({ selectionValue: "name" });
  const answered = await asking.turn({ text: "hi" });
  assert.ok(!texts(answered).includes("Hi!"), "an answer to a question is stored, not greeted");
});

test("free text never runs an action: it asks for confirmation, and a tap then runs it", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "send reprot" });
  assert.equal(h.probe.reportRuns, 0);
  assert.match(texts(events)[0], /Did you mean/);
  assert.deepEqual(
    optionsOf(events)?.options.map((o) => o.value),
    ["report"],
  );
  const confirmed = await h.turn({ selectionValue: "report", text: "Send report" });
  assert.equal(h.probe.reportRuns, 1);
  assert.deepEqual(texts(confirmed), ["Report sent."]);
});

test("tying options are offered as a choice instead of guessed", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  flow.nodes["start"] = {
    kind: "message",
    text: "Menu",
    options: [
      { label: "Billing questions", value: "bq", next: "billing" },
      { label: "Billing address", value: "ba", next: "billing" },
      { label: "Shipping", value: "sh", next: "billing" },
    ],
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "billing" });
  assert.match(texts(events)[0], /Which one did you mean/);
  assert.deepEqual(
    optionsOf(events)?.options.map((o) => o.value),
    ["bq", "ba", GUIDED_MENU_VALUE],
    "the shortlist always ends with the way back to the menu",
  );
  // The shortlist is what is now on offer, so tapping one of them works on the next turn.
  const picked = await h.turn({ selectionValue: "ba", text: "Billing address" });
  assert.deepEqual(texts(picked), ["That is all about billing."]);
});

test("requiresAuth: an anonymous user gets text and a link button, and the node does not run", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ selectionValue: "account" });
  assert.deepEqual(texts(events), ["Please log in first."]);
  const link = events.find((e) => e.type === "ui" && e.block.kind === "link_button");
  assert.deepEqual(link && link.type === "ui" ? link.block : null, {
    kind: "link_button",
    label: "Log in",
    url: "https://example.com/login",
  });
  // The user is not stranded: the menu they were on is shown again, and the node was not entered.
  assert.equal(optionsOf(events)?.options.length, 7);
  assert.equal(lastStep(h).nodeId, "start");
});

/** A harness whose flow shows only the login link (no menu) and opens it in the same tab. */
function loginOnlyHarness(extra: { reshow?: boolean; newTab?: boolean } = { reshow: false }): Harness {
  const flow = makeFlow({ reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] });
  flow.authRequired = { ...flow.authRequired!, ...extra };
  return harness({ flow });
}

test("authRequired.reshow:false: only the login link is offered, no options under it", async () => {
  const h = loginOnlyHarness({ reshow: false, newTab: false });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ selectionValue: "account" });
  assert.deepEqual(texts(events), ["Please log in first."]);
  const link = events.find((e) => e.type === "ui" && e.block.kind === "link_button");
  assert.deepEqual(link && link.type === "ui" ? link.block : null, {
    kind: "link_button",
    label: "Log in",
    url: "https://example.com/login",
    newTab: false,
  });
  // Nothing but the text and the link: no menu card, and the state is where it was.
  assert.equal(optionsOf(events), undefined);
  assert.equal(events.filter((e) => e.type === "ui").length, 1);
  assert.equal(lastStep(h).nodeId, "start");
});

test("authRequired.reshow:true / unset keeps today's behaviour: the menu is shown again", async () => {
  for (const extra of [{ reshow: true }, {}]) {
    const h = loginOnlyHarness(extra);
    await h.turn({ selectionValue: GUIDED_START_VALUE });
    const events = await h.turn({ selectionValue: "account" });
    assert.equal(optionsOf(events)?.options.length, 7);
    // No `newTab` key unless the flow set one.
    const link = events.find((e) => e.type === "ui" && e.block.kind === "link_button");
    assert.ok(link && link.type === "ui" && !("newTab" in link.block));
  }
});

test("authRequired.reshow:false: a repeat tap and typed text still work, and menu/restart escape", async () => {
  const h = loginOnlyHarness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "account" });

  // Tapping the protected entry again (a stale card) gives the prompt again, still no menu.
  const again = await h.turn({ selectionValue: "account" });
  assert.deepEqual(texts(again), ["Please log in first."]);
  assert.equal(optionsOf(again), undefined);

  // Anonymous typed text that names the protected node: the prompt, not a crash or a menu.
  const typed = await h.turn({ text: "Account" });
  assert.deepEqual(texts(typed), ["Please log in first."]);
  assert.equal(optionsOf(typed), undefined);
  assert.equal(lastStep(h).nodeId, "start");

  // The global "menu" command still brings the menu back.
  const menu = await h.turn({ text: "menu" });
  assert.ok((optionsOf(menu)?.options.length ?? 0) > 0);
});

test("authRequired.reshow:false: once logged in the protected node runs", async () => {
  const h = loginOnlyHarness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "account" });
  const inside = await h.turn({ selectionValue: "account", authUser: { id: "u1" } });
  assert.deepEqual(texts(inside), ["Your account"]);
});

test("requiresAuth: a logged-in user gets in; a protected action does not run for anonymous users", async () => {
  const h = harness();
  const user = { id: "u1" };
  await h.turn({ selectionValue: GUIDED_START_VALUE, authUser: user });
  const inside = await h.turn({ selectionValue: "account", authUser: user });
  assert.deepEqual(texts(inside), ["Your account"]);

  const anon = harness();
  await anon.turn({ selectionValue: GUIDED_START_VALUE });
  const refused = await anon.turn({ selectionValue: "orders" });
  assert.deepEqual(texts(refused), ["Please log in first."]);

  await h.turn({ selectionValue: "home", authUser: user });
  const orders = await h.turn({ selectionValue: "orders", authUser: user });
  assert.deepEqual(texts(orders), ["Here are your orders."]);
  assert.deepEqual(
    optionsOf(orders)?.options.map((o) => o.label),
    ["Order 1001", "Order 1002"],
  );
  // Options built at runtime are remembered in the saved state, so tapping one works next turn.
  const picked = await h.turn({ selectionValue: "o2", authUser: user });
  assert.deepEqual(texts(picked), ["That is all about billing."]);
});

test("a partly understood text asks 'did you mean' with the menu choice, and routes nothing by itself", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  flow.nodes["start"] = {
    kind: "message",
    text: "Menu",
    options: [
      { label: "Browse products", value: "products", next: "billing" },
      { label: "My orders", value: "orders", next: "billing" },
    ],
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });

  const events = await h.turn({ text: "show me your products" });
  assert.match(texts(events)[0], /not sure I understood/);
  assert.deepEqual(optionsOf(events)?.options.map((o) => o.value), ["products", GUIDED_MENU_VALUE]);
  assert.equal(lastStep(h).matchedBy, "fuzzy");
  assert.equal(lastStep(h).nodeId, "start", "nothing was entered yet");

  // Tapping the guess goes there; the menu choice returns to the start.
  assert.deepEqual(texts(await h.turn({ selectionValue: "products" })), ["That is all about billing."]);
  await h.turn({ text: "menu" });
  await h.turn({ text: "show me your products" });
  const back = await h.turn({ selectionValue: GUIDED_MENU_VALUE });
  assert.deepEqual(texts(back), ["Menu"]);
});

test("a guess is never an action run: tapping it is what runs the action", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  flow.nodes["start"] = {
    kind: "message",
    text: "Menu",
    options: [{ label: "Weekly report", value: "report-opt", next: "report" }],
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ text: "send me the report now" });
  assert.equal(probe.reportRuns, 0);
  await h.turn({ selectionValue: "report-opt" });
  assert.equal(probe.reportRuns, 1);
});

test("a confident answer from the root menu beats a guess among the current options", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  flow.nodes["start"] = {
    kind: "message",
    text: "Menu",
    options: [
      { label: "Shipping", value: "ship", next: "sub" },
      { label: "Billing", value: "bill", next: "billing" },
    ],
  };
  flow.nodes["sub"] = {
    kind: "message",
    text: "Shipping info",
    options: [{ label: "Track my parcel today", value: "track", next: "billing" }],
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "ship" });
  // "billing" only weakly resembles nothing here but exactly equals a root entry.
  assert.deepEqual(texts(await h.turn({ text: "billing" })), ["That is all about billing."]);
});

test("option.set: a runtime-built list tells the next node which item was picked, by tap and by typed label", async () => {
  const seen: unknown[] = [];
  const flow: GuidedFlow<TestUser> = {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: { kind: "message", text: "Hi", options: [{ label: "My orders", value: "orders", next: "list" }] },
      list: {
        kind: "action",
        targets: ["detail"],
        run: async () => ({
          options: [
            { label: "Order 1001", value: "o1", next: "detail", set: { orderId: "1001" } },
            { label: "Order 1002", value: "o2", next: "detail", set: { orderId: "1002" } },
          ],
        }),
      },
      detail: {
        kind: "action",
        targets: ["start"],
        run: async (ctx) => {
          seen.push(ctx.fields.orderId);
          return { messages: [`Order ${String(ctx.fields.orderId)} shipped.`] };
        },
      },
    },
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const list = await h.turn({ selectionValue: "orders" });
  assert.equal(
    optionsOf(list)?.options.some((o) => "set" in o),
    false,
    "the browser never sees the recorded values",
  );

  assert.deepEqual(texts(await h.turn({ selectionValue: "o2" })), ["Order 1002 shipped."]);

  // After a result with no options only the menu is offered, so go back to the start first.
  await h.turn({ text: "menu" });
  await h.turn({ selectionValue: "orders" });
  // An exact label typed (any case) is an explicit choice, same as a tap.
  assert.deepEqual(texts(await h.turn({ text: "order 1001" })).slice(-1), ["Order 1001 shipped."]);
  assert.deepEqual(seen, ["1002", "1001"]);
});

test("an action that throws: generic apology, no internal text, state rolled back, menu shown", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ selectionValue: "boom" });
  const everything = JSON.stringify(events);
  assert.equal(h.probe.boomRuns, 1);
  assert.ok(!everything.includes("hunter2"));
  assert.ok(!everything.includes("secret"));
  assert.match(texts(events)[0], /something went wrong/);
  assert.equal(optionsOf(events)?.options.length, 7);
  assert.equal(events[events.length - 1].type, "done");
  assert.deepEqual((h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields, {});
  assert.equal(lastStep(h).nodeId, "start");
});

test("ask: an invalid answer re-asks with the validator's text; a valid one is saved and moves on", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const asked = await h.turn({ selectionValue: "name" });
  const input = asked.find((e) => e.type === "ui" && e.block.kind === "text_input");
  assert.ok(input);

  const rejected = await h.turn({ text: "Al" });
  assert.deepEqual(texts(rejected), ["Please give at least 3 letters."]);
  assert.ok(rejected.some((e) => e.type === "ui" && e.block.kind === "text_input"));
  assert.equal(h.probe.reportRuns, 0);

  const accepted = await h.turn({ text: "Alice" });
  assert.deepEqual(texts(accepted), ["Report sent."]);
  assert.equal(h.probe.fieldsSeenByReport[0]["name"], "Alice");
});

test("attach: the request carries limits and combine; files reach onFiles; limits are enforced", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const asked = await h.turn({ selectionValue: "photos" });
  const request = asked.find((e) => e.type === "ui" && e.block.kind === "attachment_request");
  assert.ok(request && request.type === "ui");
  assert.deepEqual(request.block, {
    kind: "attachment_request",
    label: "Send up to 2 photos",
    accept: "image",
    multiple: true,
    validations: { max: 2, maxSizeMB: 1 },
    combine: { maxFiles: 2, format: "webp" },
  });
  assert.deepEqual(
    optionsOf(asked)?.options.map((o) => o.value),
    [GUIDED_SKIP_VALUE],
  );

  const file = (size: number): GuidedFile => ({ filename: "a.webp", mimeType: "image/webp", size, data: new Uint8Array(1) });
  const tooMany = await h.turn({ files: [file(10), file(10), file(10)] });
  assert.match(texts(tooMany)[0], /more files/);
  const tooBig = await h.turn({ files: [file(2 * 1024 * 1024)] });
  assert.match(texts(tooBig)[0], /too large/);
  assert.equal(h.probe.filesSeen.length, 0);

  const ok = await h.turn({ files: [file(1000)] });
  assert.equal(h.probe.filesSeen.length, 1);
  assert.deepEqual(texts(ok), ["Got 1 file(s).", "That is all about billing."]);
});

test("attach: typing instead of uploading asks for the file again; skip continues", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "photos" });
  const typed = await h.turn({ text: "hello" });
  assert.ok(typed.some((e) => e.type === "ui" && e.block.kind === "attachment_request"));
  const skipped = await h.turn({ selectionValue: GUIDED_SKIP_VALUE, text: "Skip photos" });
  assert.deepEqual(texts(skipped), ["That is all about billing."]);
});

test("binding: a conversation bound to one user refuses another user and anonymous callers", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE, authUser: { id: "alice" } });
  const other = await h.turn({ text: "billing", authUser: { id: "bob" } });
  assert.equal(other[0].type, "error");
  assert.equal(other[0].type === "error" && other[0].error.category, "authz");
  assert.equal(other[other.length - 1].type, "done");
  const anonymous = await h.turn({ text: "billing" });
  assert.equal(anonymous[0].type, "error");
  // The rightful user is unaffected, and nothing leaked into the refused turns.
  const rightful = await h.turn({ text: "billing", authUser: { id: "alice" } });
  assert.deepEqual(texts(rightful), ["That is all about billing."]);
});

test("binding: an anonymous conversation that logs in becomes bound to that user", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ text: "billing", authUser: { id: "alice" } });
  const other = await h.turn({ text: "billing", authUser: { id: "bob" } });
  assert.equal(other[0].type, "error");
});

test("expiry: state is saved with the idle TTL, and an expired conversation starts fresh", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  assert.equal(h.store.ttls.get("guided:state:c1"), 1800);
  h.store.data.delete("guided:state:c1"); // what the Store does when the TTL runs out
  const events = await h.turn({ text: "billing" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
});

test("a saved state pointing at a node the flow no longer has starts the conversation over", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  (h.store.data.get("guided:state:c1") as { nodeId: string }).nodeId = "deleted-in-a-deploy";
  const events = await h.turn({ text: "billing" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
});

test("concurrent turns: the second is refused as retryable; the lock is released afterwards", async () => {
  const h = harness();
  let release!: () => void;
  h.probe.gate = new Promise<void>((resolve) => (release = resolve));
  await h.turn({ selectionValue: GUIDED_START_VALUE });

  const first = h.turn({ selectionValue: "report" }); // blocks inside the action
  await new Promise((resolve) => setImmediate(resolve));
  const second = await h.turn({ selectionValue: "billing" });
  assert.equal(second[0].type, "error");
  assert.equal(second[0].type === "error" && second[0].error.retryable, true);
  assert.equal(second[second.length - 1].type, "done");

  release();
  const firstEvents = await first;
  assert.deepEqual(texts(firstEvents), ["Report sent."]);

  const third = await h.turn({ text: "menu" });
  assert.deepEqual(texts(third), ["How can I help?"]);
});

test("concurrent turns across processes: a lock held in the Store refuses the turn", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  h.store.data.set("guided:lock:c1", 1); // another process holds it
  const events = await h.turn({ text: "billing" });
  assert.equal(events[0].type, "error");
  h.store.data.delete("guided:lock:c1");
});

test("matchIntent can be replaced, and a matcher that throws counts as no match", async () => {
  const always: IntentMatcher = (_text, list) => ({ value: list[0].value, confidence: 1, method: "fuzzy" });
  const replaced = harness({ matchIntent: always });
  await replaced.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await replaced.turn({ text: "anything at all" });
  assert.deepEqual(texts(events), ["That is all about billing."]);
  assert.equal(lastStep(replaced).matchedBy, "fuzzy");

  const broken = harness({
    matchIntent: () => {
      throw new Error("matcher down");
    },
  });
  await broken.turn({ selectionValue: GUIDED_START_VALUE });
  const fallback = await broken.turn({ text: "anything at all" });
  assert.match(texts(fallback)[0], /couldn't get that/);
  assert.equal(lastStep(broken).matchedBy, "none");
});

test("every turn ends with exactly one done event", async () => {
  const h = harness();
  for (const input of [{ selectionValue: GUIDED_START_VALUE }, { text: "billing" }, { text: "zzz" }, { selectionValue: "boom" }]) {
    const events = await h.turn(input);
    assert.equal(events.filter((e) => e.type === "done").length, 1);
    assert.equal(events[events.length - 1].type, "done");
  }
});

test("the built-in menu value is reserved and returns to the start", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "billing" });
  const events = await h.turn({ selectionValue: GUIDED_MENU_VALUE });
  assert.deepEqual(texts(events), ["How can I help?"]);
});

test("a client that already disconnected: the action is not started and the conversation stays put", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const gone = new AbortController();
  gone.abort();
  const events = await h.turn({ selectionValue: "report", signal: gone.signal });
  assert.equal(h.probe.reportRuns, 0);
  assert.deepEqual(texts(events), []); // nobody is listening, so no apology either
  assert.equal(events[events.length - 1].type, "done");
  assert.equal(lastStep(h).nodeId, "start");

  // After reconnecting, the same tap works.
  const retried = await h.turn({ selectionValue: "report" });
  assert.equal(h.probe.reportRuns, 1);
  assert.deepEqual(texts(retried), ["Report sent."]);
});

test("a disconnect does not stop plain navigation, only the start of consumer code", async () => {
  const h = harness();
  const gone = new AbortController();
  gone.abort();
  const events = await h.turn({ selectionValue: GUIDED_START_VALUE, signal: gone.signal });
  assert.deepEqual(texts(events), ["How can I help?"]);
});

test("deriveUserBindingKey: uses an id when present, otherwise a stable hash", () => {
  assert.equal(deriveUserBindingKey({ id: "u1", seen: 1 }), "id:u1");
  assert.equal(deriveUserBindingKey({ id: "u1", seen: 2 }), "id:u1");
  assert.equal(deriveUserBindingKey(undefined), null);
  assert.equal(deriveUserBindingKey({ a: 1, b: 2 }), deriveUserBindingKey({ b: 2, a: 1 }));
  assert.notEqual(deriveUserBindingKey({ a: 1 }), deriveUserBindingKey({ a: 2 }));
});

// ---------------------------------------------------------------------------------------------
// Shared input fields: display / searchable / multiple / required / validations
// ---------------------------------------------------------------------------------------------

/** A small flow whose nodes exercise the dropdown, multi-pick and validated-question features. */
function inputFlow(): GuidedFlow<TestUser> {
  return {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: {
        kind: "message",
        text: "Pick a task",
        options: [
          { label: "Pick a city", value: "city", next: "city" },
          { label: "Pick toppings", value: "toppings", next: "toppings" },
          { label: "Give a pincode", value: "pin", next: "pin" },
          { label: "Give a nickname", value: "nick", next: "nick" },
          { label: "Send photos", value: "photos", next: "photos" },
        ],
      },
      city: {
        kind: "message",
        text: "Which city?",
        display: "select",
        searchable: true,
        defaultValue: "blr",
        options: [
          { label: "Bengaluru", value: "blr", next: "done" },
          { label: "Mumbai", value: "bom", next: "done" },
        ],
      },
      toppings: {
        kind: "message",
        text: "Which toppings?",
        multiple: true,
        display: "select",
        validations: { min: 1, max: 2 },
        save: "toppings",
        next: "done",
        options: [
          { label: "Cheese", value: "cheese", set: { cheesy: true } },
          { label: "Olives", value: "olives" },
          { label: "Corn", value: "corn" },
        ],
      },
      pin: {
        kind: "ask",
        prompt: "Your pincode?",
        input: { validations: { pattern: "[0-9]{6}" } },
        save: "pin",
        next: "done",
      },
      nick: {
        kind: "ask",
        prompt: "A nickname? (optional)",
        input: { required: false, validations: { maxLength: 5 } },
        save: "nick",
        next: "done",
      },
      photos: {
        kind: "attach",
        prompt: "Send up to 3 photos",
        accept: "image",
        multiple: true,
        validations: { min: 2, max: 3 },
        onFiles: async (_ctx, files) => ({ messages: [`Got ${files.length}`], next: "done" }),
      },
      done: { kind: "end", text: "Thanks." },
    },
  };
}

const smallFile = (): GuidedFile => ({ filename: "a.png", mimeType: "image/png", size: 10, data: new Uint8Array(1) });

test("a message node's display fields travel on the options block; a plain node adds none", async () => {
  const h = harness({ flow: inputFlow() });
  const menu = optionsOf(await h.turn({ selectionValue: GUIDED_START_VALUE }));
  assert.ok(menu);
  // Byte-for-byte what older servers sent: no extra keys on a plain list.
  assert.deepEqual(Object.keys(menu).sort(), ["kind", "label", "options"]);

  const city = optionsOf(await h.turn({ selectionValue: "city" }));
  assert.equal(city?.display, "select");
  assert.equal(city?.searchable, true);
  assert.equal(city?.defaultValue, "blr");
  assert.equal(city?.multiple, undefined);
});

test("the engine's own cards (a shortlist, the menu button) stay plain buttons", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "city" });
  // A vague message on the dropdown node gets the engine's own "did you mean" card.
  const events = await h.turn({ text: "bengal" });
  const card = optionsOf(events);
  assert.ok(card);
  assert.equal(card.display, undefined);
  assert.equal(card.searchable, undefined);
});

test("multiple: an array answer is saved, each pick's set is merged, and the node's next runs", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const card = optionsOf(await h.turn({ selectionValue: "toppings" }));
  assert.equal(card?.multiple, true);
  assert.equal(card?.display, "select");
  assert.deepEqual(card?.validations, { min: 1, max: 2 });

  const events = await h.turn({ selectionValue: ["cheese", "corn"], text: "Cheese, Corn" });
  assert.deepEqual(texts(events), ["Thanks."]);
  const fields = (h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields;
  assert.deepEqual(fields["toppings"], ["cheese", "corn"]);
  assert.equal(fields["cheesy"], true);
  assert.equal(lastStep(h).matchedBy, "selection");
});

test("multiple: a pick outside the offered values, or outside min/max, is refused and the card shown again", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "toppings" });

  const forged = await h.turn({ selectionValue: ["cheese", "pineapple"], text: "x" });
  assert.deepEqual(texts(forged), ["Choose one of the listed options."]);
  assert.equal(optionsOf(forged)?.multiple, true);
  assert.equal(lastStep(h).matchedBy, "none");

  const tooMany = await h.turn({ selectionValue: ["cheese", "olives", "corn"], text: "x" });
  assert.deepEqual(texts(tooMany), ["Choose at most 2."]);

  const none = await h.turn({ selectionValue: [], text: "" });
  assert.deepEqual(texts(none), ["That doesn't look right. Please try again."]);

  // Nothing was saved by any of those, and the user is still on the node.
  const state = h.store.data.get("guided:state:c1") as { nodeId: string; fields: Record<string, unknown> };
  assert.equal(state.nodeId, "toppings");
  assert.equal(state.fields["toppings"], undefined);
});

test("multiple: one tapped value (a channel with no multi-select, such as WhatsApp) counts as a pick of that one", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "toppings" });
  const events = await h.turn({ selectionValue: "olives", text: "Olives" });
  assert.deepEqual(texts(events), ["Thanks."]);
  const fields = (h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields;
  assert.deepEqual(fields["toppings"], ["olives"]);
});

test("multiple: typing 'menu' still leaves the node", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "toppings" });
  const events = await h.turn({ text: "menu" });
  assert.deepEqual(texts(events), ["Pick a task"]);
  assert.equal(lastStep(h).matchedBy, "command");
});

test("ask: validations are enforced by the server, in front of the author's own validate", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const asked = await h.turn({ selectionValue: "pin" });
  const field = asked.find((e) => e.type === "ui" && e.block.kind === "text_input");
  assert.ok(field && field.type === "ui");
  assert.deepEqual((field.block as { validations?: unknown }).validations, { pattern: "[0-9]{6}" });

  const wrong = await h.turn({ text: "56000" });
  assert.deepEqual(texts(wrong), ["That answer is not in the expected format."]);
  assert.ok(wrong.some((e) => e.type === "ui" && e.block.kind === "text_input"), "asked again");

  const right = await h.turn({ text: "560001" });
  assert.deepEqual(texts(right), ["Thanks."]);
  assert.equal((h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields["pin"], "560001");
});

test("ask: a required question refuses an empty answer; required:false accepts it", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "pin" });
  assert.deepEqual(texts(await h.turn({ text: "" })), ["That doesn't look right. Please try again."]);

  await h.turn({ text: "menu" });
  await h.turn({ selectionValue: "nick" });
  assert.deepEqual(texts(await h.turn({ text: "toolongname" })), ["Use at most 5 characters."]);
  const skipped = await h.turn({ text: "" });
  assert.deepEqual(texts(skipped), ["Thanks."]);
  assert.equal((h.store.data.get("guided:state:c1") as { fields: Record<string, unknown> }).fields["nick"], "");
});

test("attach: validations.min and validations.max bound the file count; multiple allows several", async () => {
  const h = harness({ flow: inputFlow() });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const asked = await h.turn({ selectionValue: "photos" });
  const request = asked.find((e) => e.type === "ui" && e.block.kind === "attachment_request");
  assert.ok(request && request.type === "ui");
  assert.deepEqual(request.block, {
    kind: "attachment_request",
    label: "Send up to 3 photos",
    accept: "image",
    multiple: true,
    validations: { min: 2, max: 3 },
  });

  assert.match(texts(await h.turn({ files: [smallFile()] }))[0], /at least 2/);
  assert.match(texts(await h.turn({ files: [smallFile(), smallFile(), smallFile(), smallFile()] }))[0], /more files/);
  assert.deepEqual(texts(await h.turn({ files: [smallFile(), smallFile()] })), ["Got 2", "Thanks."]);
});

// ---------------------------------------------------------------------------------------------
// locate nodes
// ---------------------------------------------------------------------------------------------

/** A flow with one required and one optional location question; `seen` records the fields the
 *  `report` action received, so a test can see what was (not) saved. */
function locateFlow(seen: Record<string, unknown>[]): GuidedFlow<TestUser> {
  return {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: {
        kind: "message",
        text: "Where to?",
        options: [
          { label: "Deliver", value: "deliver", next: "where" },
          { label: "Pickup", value: "pickup", next: "maybe" },
        ],
      },
      where: { kind: "locate", prompt: "Where should we deliver?", save: "place", next: "report" },
      maybe: { kind: "locate", prompt: "Share a pickup point?", required: false, save: "pickup", next: "report" },
      report: {
        kind: "action",
        run: async (ctx) => {
          seen.push({ ...ctx.fields });
          return { messages: ["Noted."] };
        },
      },
    },
  };
}

const PLACE = { latitude: 12.97, longitude: 77.59, name: "Cafe Roma" };

test("locate: shows a location_request card and saves the shared place in the field", async () => {
  const seen: Record<string, unknown>[] = [];
  const h = harness({ flow: locateFlow(seen) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const asked = await h.turn({ selectionValue: "deliver" });
  const card = asked.find((e) => e.type === "ui" && e.block.kind === "location_request");
  assert.ok(card && card.type === "ui");
  assert.deepEqual(card.block, { kind: "location_request", label: "Where should we deliver?" });

  assert.deepEqual(texts(await h.turn({ location: PLACE })), ["Noted."]);
  assert.deepEqual(seen, [{ place: PLACE }]);
});

test("locate: a required question refuses a turn with no place and asks again, even with words", async () => {
  const seen: Record<string, unknown>[] = [];
  const h = harness({ flow: locateFlow(seen) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "deliver" });

  for (const input of [{ text: "" }, { text: "12 Main St" }]) {
    const events = await h.turn(input);
    assert.ok(events.some((e) => e.type === "ui" && e.block.kind === "location_request"), "the card is shown again");
    assert.equal(seen.length, 0);
  }
  assert.equal(lastStep(h).matchedBy, "none");
  // Still waiting: a real place now gets through.
  assert.deepEqual(texts(await h.turn({ location: PLACE })), ["Noted."]);
});

test("locate: an optional question can be skipped with an empty turn, and saves nothing", async () => {
  const seen: Record<string, unknown>[] = [];
  const h = harness({ flow: locateFlow(seen) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "pickup" });
  assert.deepEqual(texts(await h.turn({ text: "" })), ["Noted."]);
  assert.deepEqual(seen, [{}]);
});

test("locate: typed words are not an answer to an optional question either, and 'menu' still gets out", async () => {
  const seen: Record<string, unknown>[] = [];
  const h = harness({ flow: locateFlow(seen) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "pickup" });
  assert.ok((await h.turn({ text: "near the station" })).some((e) => e.type === "ui" && e.block.kind === "location_request"));
  assert.equal(seen.length, 0);
  assert.deepEqual(texts(await h.turn({ text: "menu" })), ["Where to?"]);
});

test("locate: the place is not in the step event or anywhere the engine reports", async () => {
  const seen: Record<string, unknown>[] = [];
  const h = harness({ flow: locateFlow(seen) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "deliver" });
  await h.turn({ location: PLACE });
  assert.equal(JSON.stringify(h.steps).includes("12.97"), false);
});

test("hint: a message node's hint rides on its text event, a locate/attach hint on its block", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  const start = flow.nodes["start"];
  assert.equal(start.kind, "message");
  start.hint = "Tap one of the choices";
  const h = harness({ flow });
  const events = await h.turn({ selectionValue: GUIDED_START_VALUE });
  const text = events.find((e) => e.type === "text");
  assert.equal(text && text.type === "text" ? text.hint : undefined, "Tap one of the choices");

  // Without a hint the event has no `hint` key at all (a plain message is unchanged).
  const plain = await harness().turn({ selectionValue: GUIDED_START_VALUE });
  const plainText = plain.find((e) => e.type === "text");
  assert.ok(plainText && !("hint" in plainText));
});

test("hint: an action's hint goes with its last message", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  flow.nodes["orders"] = { kind: "action", run: async () => ({ messages: ["one", "two"], hint: "Latest first" }) };
  const h = harness({ flow });
  const user = { id: "u1" };
  await h.turn({ selectionValue: GUIDED_START_VALUE, authUser: user });
  const events = await h.turn({ selectionValue: "orders", authUser: user });
  const hints = events.flatMap((e) => (e.type === "text" ? [e.hint] : []));
  assert.deepEqual(hints, [undefined, "Latest first"]);
});

test("rich text: unknown span classes are cleaned from every text a flow emits", async () => {
  const probe: Probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [] };
  const flow = makeFlow(probe);
  const start = flow.nodes["start"];
  assert.equal(start.kind, "message");
  start.text = "Hi [there]{.purple .red} and [you]{.nope}";
  start.hint = "[psst]{.sparkle .muted}";
  const events = await harness({ flow }).turn({ selectionValue: GUIDED_START_VALUE });
  const text = events.find((e) => e.type === "text");
  assert.ok(text && text.type === "text");
  assert.equal(text.content, "Hi [there]{.red} and you");
  assert.equal(text.hint, "[psst]{.muted}");
});

/** A one-entry flow whose only action returns signals (one built-in, one bad name, one of the host's own). */
const signalFlow: GuidedFlow<TestUser> = {
  start: "start",
  onUnmatched: "start",
  nodes: {
    start: { kind: "message", text: "Hi", options: [{ label: "Change language", value: "lang", next: "lang" }] },
    lang: {
      kind: "action",
      run: async () => ({
        messages: ["Language changed."],
        signals: [{ name: "sentix.locale", payload: { locale: "hi" } }, { name: "bad name" }, { name: "app.note" }],
      }),
    },
  },
};

test("signals: an action's signals are sent after its messages and before its options, invalid ones dropped", async () => {
  const h = harness({ flow: signalFlow });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const original = console.warn;
  const warnings: string[] = [];
  console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
  let events: ChatEvent[];
  try {
    events = await h.turn({ selectionValue: "lang" });
  } finally {
    console.warn = original;
  }
  const order = events.map((e) => (e.type === "ui" ? `ui:${e.block.kind}` : e.type));
  assert.deepEqual(order, ["text", "signal", "signal", "ui:options", "done"]);
  const signals = events.filter((e) => e.type === "signal");
  assert.deepEqual(signals, [
    { type: "signal", name: "sentix.locale", payload: { locale: "hi" } },
    { type: "signal", name: "app.note" },
  ]);
  assert.equal(warnings.length, 1, "the bad signal is logged once");
});

test("signals: a result without signals sends none", async () => {
  const h = harness();
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ selectionValue: "report" });
  assert.ok(!events.some((e) => e.type === "signal"));
});

test("per-turn strings: the engine's own texts follow the resolver, turn by turn", async () => {
  const seen: Array<{ locale?: string; user?: string; conversationId: string }> = [];
  const h = harness({
    stringsResolver: ({ locale, authUser, conversationId }) => {
      seen.push({ locale, user: authUser?.id, conversationId });
      return locale === "hi" ? { unmatched: "माफ़ कीजिए, समझ नहीं आया।", menuLabel: "मुख्य मेनू", optionsLabel: "कृपया चुनें:" } : {};
    },
  });
  await h.turn({ selectionValue: GUIDED_START_VALUE, locale: "en" });
  const english = await h.turn({ text: "zzzz qqqq", locale: "en" });
  assert.match(texts(english)[0], /Sorry, I couldn't get that/);

  const hindi = await h.turn({ text: "zzzz qqqq", locale: "hi", authUser: { id: "u9" } });
  assert.equal(texts(hindi)[0], "माफ़ कीजिए, समझ नहीं आया।");
  assert.equal(optionsOf(hindi)?.label, "कृपया चुनें:");
  // The built-in "back to the menu" entry (offered after an end node) follows the language too.
  const ended = await h.turn({ selectionValue: "billing", locale: "hi", authUser: { id: "u9" } });
  assert.equal(optionsOf(ended)?.options.at(-1)?.label, "मुख्य मेनू");
  assert.deepEqual(seen[2], { locale: "hi", user: "u9", conversationId: "c1" });
});

test("per-turn strings: a resolver result is merged over the defaults, empty or non-string values are ignored", async () => {
  const h = harness({ stringsResolver: () => ({ unmatched: "", busy: 5 as unknown as string, menuLabel: "Home" }) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const events = await h.turn({ text: "zzzz qqqq" });
  assert.match(texts(events)[0], /Sorry, I couldn't get that/, "an empty override keeps the default");
  const ended = await h.turn({ selectionValue: "billing" });
  assert.equal(optionsOf(ended)?.options.at(-1)?.label, "Home");
});

test("per-turn strings: a resolver that throws never fails the turn, the defaults are used and the error is logged", async () => {
  const h = harness({
    stringsResolver: async () => {
      throw new Error("lookup failed");
    },
  });
  const original = console.error;
  const logged: unknown[][] = [];
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    await h.turn({ selectionValue: GUIDED_START_VALUE });
    const events = await h.turn({ text: "zzzz qqqq" });
    assert.match(texts(events)[0], /Sorry, I couldn't get that/);
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 2);
});

test("per-turn strings: the busy refusal uses the turn's own language", async () => {
  const probe = { reportRuns: 0, boomRuns: 0, filesSeen: [], fieldsSeenByReport: [], gate: undefined as Promise<void> | undefined };
  let release!: () => void;
  probe.gate = new Promise<void>((resolve) => (release = resolve));
  const flow = makeFlow(probe as Probe);
  const h = harness({ flow, stringsResolver: ({ locale }) => (locale === "hi" ? { busy: "कृपया रुकिए।" } : {}) });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  const first = h.turn({ selectionValue: "report", authUser: { id: "u1" } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await h.turn({ text: "again", locale: "hi", authUser: { id: "u1" } });
  const error = second.find((e) => e.type === "error");
  assert.equal(error?.type === "error" ? error.error.message : "", "कृपया रुकिए।");
  release();
  await first;
});

test("commands: a server's own phrases (any language) go back to the start, the built-in ones still work", async () => {
  const h = harness({ commands: ["मुख्य मेनू", "Menu Principal"] });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "account", authUser: { id: "u1" } });
  const viaNative = await h.turn({ text: "मुख्य मेनू", authUser: { id: "u1" } });
  assert.equal(lastStep(h).matchedBy, "command");
  assert.equal(lastStep(h).nodeId, "start");
  assert.deepEqual(texts(viaNative), ["How can I help?"]);

  await h.turn({ selectionValue: "account", authUser: { id: "u1" } });
  await h.turn({ text: "  menu   PRINCIPAL!! ", authUser: { id: "u1" } });
  assert.equal(lastStep(h).matchedBy, "command", "compared after normalisation");

  await h.turn({ selectionValue: "account", authUser: { id: "u1" } });
  await h.turn({ text: "restart", authUser: { id: "u1" } });
  assert.equal(lastStep(h).matchedBy, "command", "the English built-ins are kept");
});

test("commands: also a way out of a question, and an unknown phrase is not a command", async () => {
  const h = harness({ commands: ["मुख्य मेनू"] });
  await h.turn({ selectionValue: GUIDED_START_VALUE });
  await h.turn({ selectionValue: "name" });
  await h.turn({ text: "मुख्य मेनू" });
  assert.equal(lastStep(h).matchedBy, "command");
  assert.equal(lastStep(h).nodeId, "start");
  await h.turn({ selectionValue: "name" });
  await h.turn({ text: "Asha" });
  assert.notEqual(lastStep(h).matchedBy, "command", "an ordinary answer is still an answer");
});

test("optionsLabel: a node's own heading follows the language an action just set, not the turn's strings", async () => {
  // The turn's strings are resolved once, from the locale the turn *arrived* with, so on the turn
  // an action switches to Hindi the engine's own heading is still English. A node `optionsLabel`
  // reads the fields the action just wrote.
  const flow: GuidedFlow<TestUser> = {
    start: "start",
    onUnmatched: "start",
    nodes: {
      start: { kind: "message", text: "Hi", options: [{ label: "Hindi", value: "hi", next: "setHi" }] },
      setHi: { kind: "action", run: async () => ({ set: { lang: "hi" }, next: "menu" }) },
      menu: {
        kind: "message",
        text: "मेनू",
        optionsLabel: (ctx) => (ctx.fields.lang === "hi" ? "कृपया चुनें:" : "Please choose one:"),
        options: [{ label: "वापस", value: "back", next: "start" }],
      },
    },
  };
  const h = harness({ flow });
  await h.turn({ selectionValue: GUIDED_START_VALUE, locale: "en" });
  const events = await h.turn({ selectionValue: "hi", locale: "en" });
  assert.equal(optionsOf(events)?.label, "कृपया चुनें:");
});
