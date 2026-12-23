import { test } from "node:test";
import assert from "node:assert/strict";
import { GUIDED_START_VALUE, type AttachmentRequestBlock, type ChatEvent, type OptionsBlock, type TextInputBlock } from "@sentix-ai/protocol";
import type { Store } from "@sentix-ai/types";
import { GuidedEngine, type GuidedTurnInput } from "./guided/engine.js";
import { createBuiltinMatcher } from "./guided/matcher.js";
import { resolveGuidedStrings } from "./guided/strings.js";
import { validateFlow } from "./guided/validate-flow.js";
import { createShopFlow, verifyShopUser, type ShopUser } from "./dev-guided-flow.js";

/**
 * Walks the sample flow the dev server serves, so it cannot quietly rot: it must pass the strict
 * validator (every code-driven node declares its `targets`), and each branch must do what its
 * comments say.
 */
class MemoryStore implements Store {
  private readonly data = new Map<string, unknown>();
  async get(key: string): Promise<unknown> {
    return this.data.get(key);
  }
  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, value);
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

function shop(): {
  turn: (input: Partial<GuidedTurnInput<ShopUser>>) => Promise<ChatEvent[]>;
  orders: ReturnType<typeof createShopFlow>["orders"];
} {
  const { flow, orders } = createShopFlow();
  const engine = new GuidedEngine<ShopUser>({
    flow,
    store: new MemoryStore(),
    strings: resolveGuidedStrings(),
    matchIntent: createBuiltinMatcher(),
    conversationTtlSeconds: 1800,
  });
  let counter = 0;
  return {
    orders,
    turn: async (input) => {
      const events: ChatEvent[] = [];
      await engine.handleTurn({ conversationId: "shop-1", turnId: `t${++counter}`, text: "", ...input }, (event) => events.push(event));
      return events;
    },
  };
}

const texts = (events: ChatEvent[]): string[] => events.flatMap((e) => (e.type === "text" ? [e.content] : []));
const blocks = (events: ChatEvent[]) => events.flatMap((e) => (e.type === "ui" ? [e.block] : []));
const labels = (events: ChatEvent[]): string[] =>
  blocks(events).flatMap((b) => (b.kind === "options" ? (b as OptionsBlock).options.map((o) => o.label) : []));

const U1 = { id: "u1" };

test("the sample flow passes the strict validator, so the unreachable-node check is on", () => {
  assert.doesNotThrow(() => validateFlow(createShopFlow().flow));
});

test("the main menu shows the four entries, each with a muted description", async () => {
  const { turn } = shop();
  const events = await turn({ selectionValue: GUIDED_START_VALUE });
  const options = blocks(events).flatMap((b) => (b.kind === "options" ? (b as OptionsBlock).options : []));
  assert.deepEqual(options.map((o) => o.label), ["Browse products", "My orders", "Return a damaged item", "Call me back"]);
  assert.ok(options.every((o) => typeof o.description === "string" && o.description.length > 0));
});

test("orders: anonymous visitors get the log-in link; a signed-in user picks an order and cancels it after a confirm", async () => {
  const anon = shop();
  await anon.turn({ selectionValue: GUIDED_START_VALUE });
  const refused = await anon.turn({ selectionValue: "orders" });
  assert.deepEqual(texts(refused), ["Please log in to see your orders."]);
  assert.ok(blocks(refused).some((b) => b.kind === "link_button"));

  const { turn, orders } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE, authUser: U1 });
  const list = await turn({ selectionValue: "orders", authUser: U1 });
  assert.deepEqual(labels(list), ["Order #1001", "Order #1002"]);

  const detail = await turn({ selectionValue: "order-1002", authUser: U1 });
  assert.deepEqual(texts(detail), ["Order #1002: Non-stick pan set, status processing."]);
  assert.deepEqual(labels(detail), ["Cancel this order", "Back to my orders"]);

  const confirm = await turn({ selectionValue: "cancel-order", authUser: U1 });
  assert.deepEqual(texts(confirm), ["Cancel order #1002? This cannot be undone."]);
  assert.equal(orders.get("u1")?.find((o) => o.id === "1002")?.status, "processing", "nothing changes before the confirm");

  const done = await turn({ selectionValue: "cancel-yes", authUser: U1 });
  assert.deepEqual(texts(done), ["Order #1002 is cancelled."]);
  assert.equal(orders.get("u1")?.find((o) => o.id === "1002")?.status, "cancelled");
});

test("orders: a shipped order cannot be cancelled, and the other user's orders are not reachable", async () => {
  const { turn } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE, authUser: U1 });
  await turn({ selectionValue: "orders", authUser: U1 });
  const shipped = await turn({ selectionValue: "order-1001", authUser: U1 });
  assert.deepEqual(labels(shipped), ["Back to my orders"]);

  // Another user's conversation id is bound to u1 now; the same conversation refuses u2.
  const other = await turn({ selectionValue: "orders", authUser: { id: "u2" } });
  assert.ok(!texts(other).some((t) => t.includes("1001")));
});

test("return: skipping photos goes on to the reason, which is validated, then confirmed and recorded", async () => {
  const { turn } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const ask = await turn({ selectionValue: "return" });
  const request = blocks(ask).find((b): b is AttachmentRequestBlock => b.kind === "attachment_request");
  assert.ok(request, "an attachment request is shown");
  assert.equal(request.combine?.format, "webp");
  assert.equal(request.combine?.maxFiles, 4);

  const skipped = await turn({ selectionValue: "__skip__" });
  // An `ask` node's prompt is the label of the input the widget shows, not a separate bubble.
  assert.deepEqual(blocks(skipped).flatMap((b) => (b.kind === "text_input" ? [b.label] : [])), ["In a few words, what is wrong with the item?"]);

  assert.deepEqual(texts(await turn({ text: "bad" })), ["Please write a little more, at least a few words."]);

  const confirm = await turn({ text: "the handle is cracked" });
  assert.deepEqual(texts(confirm), ['Send this return request? "the handle is cracked"']);

  const sent = await turn({ selectionValue: "return-send" });
  assert.deepEqual(texts(sent), ["Your return request is recorded. Reference RET-0001."]);
});

test("return: files reach the handler as one combined file", async () => {
  const { turn } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE });
  await turn({ selectionValue: "return" });
  const received = await turn({ files: [{ filename: "combined.webp", mimeType: "image/webp", size: 2048, data: new Uint8Array(2048) }] });
  assert.deepEqual(texts(received).slice(0, 1), ["Thanks, we received 1 picture (2 KB)."]);
});

test("call me back: a bad number is re-asked, a good one is saved and used", async () => {
  const { turn } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const ask = await turn({ selectionValue: "callback" });
  const field = blocks(ask).find((b): b is TextInputBlock => b.kind === "text_input");
  assert.ok(field, "a text input is shown");
  assert.equal(field.inputType, "mobile");

  // Too short and wrong shape: the built-in mobile rule refuses both before any flow code runs.
  assert.deepEqual(texts(await turn({ text: "12345" })), ["Use at least 10 characters."]);
  assert.deepEqual(texts(await turn({ text: "5876543210" })), ["That answer is not in the expected format."]);
  assert.deepEqual(texts(await turn({ text: "9876543210" })), ["Thanks. We will call 9876543210 within one working day."]);
});

test("free text routes by keyword, and an action is only suggested, never run", async () => {
  const { turn } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE });
  const products = await turn({ text: "products please" });
  assert.deepEqual(texts(products), ["Here is what we sell."]);

  const { turn: turn2 } = shop();
  await turn2({ selectionValue: GUIDED_START_VALUE, authUser: U1 });
  const suggested = await turn2({ text: "where is my parcel", authUser: U1 });
  assert.deepEqual(texts(suggested), ["Did you mean this? Tap it to continue."]);
});

test("a partly understood sentence gets 'did you mean' with the menu choice instead of the fallback", async () => {
  const { turn } = shop();
  await turn({ selectionValue: GUIDED_START_VALUE });
  // Shares only "return" with the entry "Return a damaged item": too little to act on.
  const events = await turn({ text: "I want to return something" });
  assert.deepEqual(texts(events), ["I'm not sure I understood. Did you mean one of these?"]);
  assert.deepEqual(labels(events), ["Return a damaged item", "Back to the main menu"]);
});

test("verifyShopUser: only the two sample users are accepted", async () => {
  assert.deepEqual(await verifyShopUser({ userId: "u1" }), { id: "u1" });
  assert.equal(await verifyShopUser({ userId: "root" }), null);
  assert.equal(await verifyShopUser(undefined), null);
});
