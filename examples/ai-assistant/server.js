/**
 * Example 3: an AI assistant with tools. The model decides when to call them.
 *
 *     node examples/ai-assistant/server.js                          offline: a scripted mock model
 *     OPENAI_API_KEY=sk-... node examples/ai-assistant/server.js    a real model (npm i @ai-sdk/openai)
 *
 * Then open http://localhost:3000 and try "where is order 1002?" or "book a table".
 *
 * Two tools: one looks something up, one asks the visitor a structured question (a form) by
 * returning a `ui` block next to its result.
 */
import { z } from "zod";
import { createSentixServer } from "sentix-ai";
import { defineSentixTool } from "sentix-ai/types";
import { startExample } from "../serve.js";
import { createMockModel } from "./mock-model.js";

const PORT = Number(process.env.PORT ?? 3000);

/** Tool 1: a plain lookup. The model fills `orderId` from what the visitor said. */
const getOrderStatus = defineSentixTool({
  name: "getOrderStatus",
  description: "Looks up the status of an order by its 4-digit order number.",
  inputSchema: z.object({ orderId: z.string() }),
  async execute({ orderId }) {
    const orders = { 1001: "delivered", 1002: "out for delivery, arriving today", 1003: "packing" };
    return { orderId, status: orders[orderId] ?? "not found" }; // call your own API or database here
  },
});

/** Tool 2: asks the visitor for details with a form. The widget draws it; the answer comes back as a message. */
const bookTable = defineSentixTool({
  name: "bookTable",
  description: "Starts a table booking. Shows the visitor a form to fill in.",
  inputSchema: z.object({}),
  async execute() {
    return {
      message: "Showing the booking form to the visitor.",
      ui: {
        kind: "form",
        label: "Book a table",
        fields: [
          { key: "name", kind: "text_input", label: "Your name" },
          { key: "day", kind: "text_input", label: "Day", inputType: "date" },
          { key: "guests", kind: "options", label: "Guests", options: ["1", "2", "3", "4"].map((n) => ({ label: n, value: n })) },
        ],
      },
    };
  },
});

/** A real model when a key is set, else the offline mock so the example always runs. */
async function pickModel() {
  if (!process.env.OPENAI_API_KEY) return { model: createMockModel(), mock: true };
  const { createOpenAI } = await import("@ai-sdk/openai"); // your own provider package
  return { model: createOpenAI({ apiKey: process.env.OPENAI_API_KEY })("gpt-4o-mini"), mock: false };
}

const { model, mock } = await pickModel();

const bot = createSentixServer({
  tools: [getOrderStatus, bookTable],
  systemPrompt: "You are the friendly assistant of Bean There coffee shop. Use tools instead of guessing. Keep answers short.",
  ai: { model },
  security: { allowedOrigins: [`http://localhost:${PORT}`] },
  // Moderation asks the model to classify each message. The scripted mock can't do that, so it is off for the mock only.
  ...(mock && { guardrails: { moderation: { categories: { violence: "off", hate: "off", self_harm: "off", sexual: "off", harassment: "off" } } } }),
});

// Server events: see what the bot is doing without any logging framework.
bot.on("toolCall", ({ name, durationMs, error }) => console.log(`tool ${name}: ${error ? "failed " + error : "ok"} (${durationMs.toFixed(0)} ms)`));
bot.on("turnDone", ({ durationMs, usage }) => console.log(`turn done in ${durationMs.toFixed(0)} ms, ${usage.totalTokens ?? "?"} tokens`));

console.log(mock ? "Using the offline mock model (set OPENAI_API_KEY for a real one)." : "Using OpenAI gpt-4o-mini.");
startExample({ name: "ai-assistant", dir: import.meta.dirname, handler: bot.handler, port: PORT });
