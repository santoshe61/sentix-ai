/**
 * Example 2: a guided bot with login. Shows how the page tells the bot who the visitor is.
 *
 *     node examples/guided-orders/server.js        then open http://localhost:3000
 *
 * Anonymous visitors can browse. "My orders" needs a login (`requiresAuth`), and its list is built
 * at runtime from that visitor's own orders. The page has two fake "Log in as ..." buttons.
 */
import { createSentixGuidedServer } from "sentix-ai/guided";
import { startExample } from "../serve.js";

const PORT = Number(process.env.PORT ?? 3000);

/** Your database, in miniature. */
const ORDERS = {
  ana: [
    { id: "1001", item: "Steel kettle", status: "shipped" },
    { id: "1002", item: "Pan set", status: "processing" },
  ],
  ben: [{ id: "2001", item: "Garden hose", status: "processing" }],
};

/**
 * Turns the token the page sent (`bot.setAuth(token)`) into a user, or null for "anonymous".
 * Here the token is just a name. In real life verify a session cookie or a signed token.
 */
async function verifyAuth(token) {
  return typeof token === "string" && ORDERS[token] ? { id: token } : null;
}

/** Looks up the order the visitor picked (the list below records it in `ctx.fields.orderId`). */
const pickedOrder = (ctx) => ORDERS[ctx.authUser.id].find((o) => o.id === ctx.fields.orderId);

const bot = createSentixGuidedServer({
  verifyAuth,
  flow: {
    start: "start",
    onUnmatched: "start",
    // What an anonymous visitor sees when they reach a node that needs a login.
    authRequired: { text: "Please log in to see your orders.", linkLabel: "How to log in", linkUrl: "https://example.com/login" },
    nodes: {
      start: {
        kind: "message",
        text: "Welcome to **Acme Shop**.",
        options: [
          { label: "Shipping info", value: "shipping", next: "shipping" },
          { label: "My orders", value: "orders", description: "Needs a login", next: "orders", phrases: ["track", "parcel", "delivery"] },
        ],
      },
      shipping: { kind: "end", text: "Free shipping over 50. Delivery takes 2-4 days.", next: "start" },

      // Needs a login, and builds its option list from the visitor's own data.
      orders: {
        kind: "action",
        requiresAuth: true,
        targets: ["order"], // where this node can lead (lets the server check your flow at startup)
        run: async (ctx) => ({
          messages: [`Hi ${ctx.authUser.id}! Pick an order.`],
          options: ORDERS[ctx.authUser.id].map((o) => ({
            label: `Order #${o.id}`,
            value: `order-${o.id}`,
            description: `${o.item} (${o.status})`,
            next: "order",
            set: { orderId: o.id }, // remembered for the next node
          })),
        }),
      },
      order: {
        kind: "action",
        requiresAuth: true,
        targets: ["cancel-do", "orders"],
        run: async (ctx) => {
          const order = pickedOrder(ctx);
          const options = [{ label: "Back to my orders", value: "back", next: "orders" }];
          if (order.status === "processing") options.unshift({ label: "Cancel this order", value: "cancel", next: "cancel-do" });
          return { messages: [`Order #${order.id}: ${order.item}, **${order.status}**.`], options };
        },
      },
      "cancel-do": {
        kind: "action",
        requiresAuth: true,
        targets: [],
        run: async (ctx) => {
          pickedOrder(ctx).status = "cancelled";
          return { messages: ["Done. Your order is cancelled."] };
        },
      },
    },
  },
  security: { allowedOrigins: [`http://localhost:${PORT}`] },
});

startExample({ name: "guided-orders", dir: import.meta.dirname, handler: bot.handler, port: PORT });
