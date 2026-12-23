import type { GuidedFlow } from "@sentix-ai/types";

/**
 * A sample guided flow for an imaginary shop ("Acme Shop"), used by `dev-guided-server.ts` and by
 * `dev-guided-flow.test.ts`. Dev-only, never exported from the package: it exists to show, in
 * one readable place, every node kind and the features a real flow combines:
 *
 *  - a main menu whose options carry a muted description;
 *  - a static branch (products) that ends in `end` nodes;
 *  - a branch behind a login (`requiresAuth`) whose list is built at runtime from the user's own
 *    records, where each option records WHICH record it stands for through `set`;
 *  - a confirm / cancel step before a change is made;
 *  - an `attach` node that asks the widget to merge several photos into one (`combine`) and can be
 *    skipped;
 *  - an `ask` node for a mobile number, validated on the server.
 *
 * Every code-driven node (an action, an attach node) lists its possible next nodes in `targets`,
 * so `validateFlow` can check them and keep its unreachable-node check on.
 */

/** The shape of the signed-in user the sample `verifyAuth` returns. */
export interface ShopUser {
  /** Stable id: the conversation is bound to it, so it must never change for one person. */
  id: string;
}

/** One order in the sample's fake data. */
interface ShopOrder {
  id: string;
  item: string;
  status: "processing" | "shipped" | "cancelled";
}

/**
 * Builds the sample flow over its own private fake order data, so each call (each test, each
 * dev-server start) starts from the same orders.
 *
 * @returns The flow, and the fake order table so a test can look at what the flow changed.
 */
export function createShopFlow(): { flow: GuidedFlow<ShopUser>; orders: Map<string, ShopOrder[]> } {
  /** Orders by user id. In a real flow this is the shop's own database or API. */
  const orders = new Map<string, ShopOrder[]>([
    [
      "u1",
      [
        { id: "1001", item: "Steel kettle", status: "shipped" },
        { id: "1002", item: "Non-stick pan set", status: "processing" },
      ],
    ],
    ["u2", [{ id: "1003", item: "Garden hose", status: "processing" }]],
  ]);
  let returnCounter = 0;

  /** Finds the order the user picked in the list (recorded in `fields.orderId` by `set`). */
  const pickedOrder = (userId: string | undefined, orderId: unknown): ShopOrder | undefined =>
    (userId ? orders.get(userId) : undefined)?.find((order) => order.id === orderId);

  const flow: GuidedFlow<ShopUser> = {
    start: "start",
    onUnmatched: "start",
    authRequired: {
      text: "Please log in to see your orders.",
      linkLabel: "Log in",
      linkUrl: "https://example.com/login",
    },
    nodes: {
      start: {
        kind: "message",
        text: "Welcome to Acme Shop. What can I help you with?",
        options: [
          { label: "Browse products", value: "products", description: "Kitchen and garden", next: "products", phrases: ["products", "catalogue", "shop", "buy"] },
          { label: "My orders", value: "orders", description: "Track or cancel an order (log-in needed)", next: "orders-list", phrases: ["track", "delivery", "parcel"] },
          { label: "Return a damaged item", value: "return", description: "Send photos and we sort it out", next: "return-photos", phrases: ["refund", "broken", "damaged"] },
          { label: "Call me back", value: "callback", description: "Leave your mobile number", next: "ask-mobile", phrases: ["phone", "call"] },
        ],
      },

      // --- A plain static branch ---------------------------------------------------------
      products: {
        kind: "message",
        text: "Here is what we sell.",
        options: [
          { label: "Kitchen", value: "kitchen", description: "Kettles, pans, knives", next: "kitchen" },
          { label: "Garden", value: "garden", description: "Hoses, tools, planters", next: "garden" },
        ],
      },
      kitchen: { kind: "end", text: "Kitchen: kettles from 25, pan sets from 60, knife blocks from 45.", next: "start" },
      garden: { kind: "end", text: "Garden: hoses from 15, hand tools from 10, planters from 8.", next: "start" },

      // --- Behind a login, with a list built at runtime ----------------------------------
      "orders-list": {
        kind: "action",
        requiresAuth: true,
        targets: ["order-detail"],
        run: async (ctx) => {
          const mine = orders.get((ctx.authUser as ShopUser).id) ?? [];
          if (mine.length === 0) return { messages: ["You have no orders yet."] };
          return {
            messages: ["Here are your orders. Pick one."],
            options: mine.map((order) => ({
              label: `Order #${order.id}`,
              value: `order-${order.id}`,
              description: `${order.item} (${order.status})`,
              next: "order-detail",
              // Tells the next node which order this option stands for.
              set: { orderId: order.id },
            })),
          };
        },
      },
      "order-detail": {
        kind: "action",
        requiresAuth: true,
        targets: ["cancel-confirm", "orders-list"],
        run: async (ctx) => {
          const order = pickedOrder(ctx.authUser?.id, ctx.fields.orderId);
          if (!order) return { messages: ["I could not find that order."], next: "orders-list" };
          const options = [{ label: "Back to my orders", value: "back-orders", next: "orders-list" }];
          // Only an order that is not already cancelled or on its way can be cancelled.
          if (order.status === "processing") options.unshift({ label: "Cancel this order", value: "cancel-order", next: "cancel-confirm" });
          return { messages: [`Order #${order.id}: ${order.item}, status ${order.status}.`], options };
        },
      },
      "cancel-confirm": {
        kind: "message",
        requiresAuth: true,
        text: (ctx) => `Cancel order #${String(ctx.fields.orderId)}? This cannot be undone.`,
        options: [
          { label: "Yes, cancel it", value: "cancel-yes", next: "cancel-do" },
          { label: "No, keep it", value: "cancel-no", next: "order-detail" },
        ],
      },
      "cancel-do": {
        kind: "action",
        requiresAuth: true,
        targets: [],
        run: async (ctx) => {
          const order = pickedOrder(ctx.authUser?.id, ctx.fields.orderId);
          if (order?.status !== "processing") return { messages: ["That order can no longer be cancelled."] };
          order.status = "cancelled";
          return { messages: [`Order #${order.id} is cancelled.`] };
        },
      },

      // --- A file request that merges photos into one, and can be skipped ----------------
      "return-photos": {
        kind: "attach",
        prompt: "Please add photos of the damage. We will join them into one picture.",
        accept: "image",
        validations: { max: 4, maxSizeMB: 10 },
        combine: { maxFiles: 4, format: "webp", direction: "vertical", gap: 8, numbered: true },
        skip: { label: "Skip photos", next: "return-reason" },
        targets: ["return-reason"],
        onFiles: async (_ctx, files) => ({
          messages: [`Thanks, we received ${files.length} picture${files.length === 1 ? "" : "s"} (${Math.round(files.reduce((sum, f) => sum + f.size, 0) / 1024)} KB).`],
          next: "return-reason",
        }),
      },
      "return-reason": {
        kind: "ask",
        prompt: "In a few words, what is wrong with the item?",
        input: { inputType: "multiline", placeholder: "For example: the handle is cracked", validations: { maxLength: 300 } },
        save: "reason",
        validate: (value) => (value.trim().length < 5 ? "Please write a little more, at least a few words." : null),
        next: "return-confirm",
      },
      "return-confirm": {
        kind: "message",
        text: (ctx) => `Send this return request? "${String(ctx.fields.reason)}"`,
        options: [
          { label: "Send it", value: "return-send", next: "return-done" },
          { label: "Cancel", value: "return-cancel", next: "start" },
        ],
      },
      "return-done": {
        kind: "action",
        targets: [],
        run: async () => {
          returnCounter += 1;
          return { messages: [`Your return request is recorded. Reference RET-${String(returnCounter).padStart(4, "0")}.`] };
        },
      },

      // --- A mobile number, checked on the server ----------------------------------------
      "ask-mobile": {
        kind: "ask",
        prompt: "What mobile number can we call?",
        // The "mobile" input type carries its own rule (10 digits starting 6-9). The server checks
        // it on every answer, so no `validate` function is needed for a plain shape check.
        input: { inputType: "mobile", placeholder: "9876543210" },
        save: "mobile",
        next: "callback-done",
      },
      "callback-done": {
        kind: "action",
        targets: [],
        run: async (ctx) => ({ messages: [`Thanks. We will call ${String(ctx.fields.mobile)} within one working day.`] }),
      },
    },
  };

  return { flow, orders };
}

/**
 * A stand-in for a real `verifyAuth`: the "token" is just `{ userId }` (set in the browser console
 * with `window.__chatbot.setAuth({ userId: "u1" })`), accepted only for a user the sample knows.
 * A real deployment must verify a real credential here; this only works because nothing behind it
 * is real data.
 *
 * @param token - What the widget sent, never trusted beyond the lookup below.
 * @returns The user, or `null` for an anonymous visitor.
 */
export async function verifyShopUser(token: unknown): Promise<ShopUser | null> {
  const userId = (token as { userId?: unknown } | null | undefined)?.userId;
  return userId === "u1" || userId === "u2" ? { id: userId } : null;
}
