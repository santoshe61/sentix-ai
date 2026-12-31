/**
 * Example 1: a guided FAQ bot. No AI model, no API key, no cost per message.
 *
 *     node examples/guided-faq/server.js        then open http://localhost:3000
 *
 * It shows a menu, answers from fixed text, asks one validated question (a callback number) and
 * runs a little code (an `action` node) to answer "are we open now?".
 */
import { createSentixGuidedServer } from "sentix-ai/guided";
import { startExample } from "../serve.js";

const PORT = Number(process.env.PORT ?? 3000);

const bot = createSentixGuidedServer({
  flow: {
    start: "start",
    onUnmatched: "start", // text the bot can't understand shows the menu again
    nodes: {
      // A menu. `phrases` are extra words that also pick an option when typed ("when do you open?").
      start: {
        kind: "message",
        text: "Hi, I'm the **Bean There** coffee shop bot. What would you like to know?",
        options: [
          { label: "Opening hours", value: "hours", description: "Are we open right now?", next: "hours", phrases: ["open", "close", "time"] },
          { label: "Menu and prices", value: "menu", next: "menu", phrases: ["coffee", "price", "cost", "drink"] },
          { label: "Call me back", value: "callback", description: "Leave your number", next: "ask-phone", phrases: ["phone", "call"] },
        ],
      },

      // `action` runs your code. Here it looks at the clock, but it could call your API.
      hours: {
        kind: "action",
        targets: ["start"],
        run: async () => {
          const hour = new Date().getHours();
          const open = hour >= 8 && hour < 18;
          return {
            messages: [open ? "We are **open** right now. Mon-Sat, 8am to 6pm." : "We are **closed** right now. Mon-Sat, 8am to 6pm."],
            options: [{ label: "Back to the menu", value: "back", next: "start" }],
          };
        },
      },

      // `end` is a final answer with a way back.
      menu: {
        kind: "end",
        text: "## Menu\n- Espresso [2.50]{.badge .green}\n- Flat white [3.50]{.badge .green}\n- Cold brew [4.00]{.badge .green}\n\n[Oat milk is free.]{.muted}",
        next: "start",
      },

      // `ask` asks one question. "mobile" has a built-in rule; the server re-checks every answer.
      "ask-phone": {
        kind: "ask",
        prompt: "What mobile number should we call?",
        input: { inputType: "mobile", placeholder: "9876543210" },
        save: "phone", // stored as ctx.fields.phone
        next: "callback-done",
      },
      "callback-done": {
        kind: "action",
        targets: [],
        run: async (ctx) => ({ messages: [`Thanks! We'll call ${ctx.fields.phone} today.`] }),
      },
    },
  },
  // The page and the API share one origin here, so that origin is the only one we allow.
  security: { allowedOrigins: [`http://localhost:${PORT}`] },
});

bot.on("guidedStep", ({ nodeId, matchedBy }) => console.log(`-> ${nodeId} (read as: ${matchedBy})`));

startExample({ name: "guided-faq", dir: import.meta.dirname, handler: bot.handler, port: PORT });
