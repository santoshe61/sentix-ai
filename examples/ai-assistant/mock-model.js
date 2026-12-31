/**
 * A scripted stand-in for a language model, so the example runs with no API key.
 *
 * It is NOT intelligent: it looks for a few words in the visitor's last message and either calls a
 * tool or answers with a fixed sentence. A real model (OpenAI, Anthropic, ...) replaces this file
 * with one line: `ai: { model: openai("gpt-4o") }`.
 *
 * The Vercel AI SDK calls the model once per "step": step 1 may ask for a tool call, step 2 sees the
 * tool result and writes the final answer. `MockLanguageModelV4` from `ai/test` lets us script that.
 */
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

/** The text of the last message with the given role. */
function lastText(prompt, role) {
  const message = [...prompt].reverse().find((m) => m.role === role);
  return (message?.content ?? []).filter((p) => p.type === "text").map((p) => p.text).join(" ");
}

/** A stream that just says `text`. */
const say = (text) => ({
  stream: convertArrayToReadableStream([
    { type: "stream-start", warnings: [] },
    { type: "text-start", id: "0" },
    { type: "text-delta", id: "0", delta: text },
    { type: "text-end", id: "0" },
    { type: "finish", finishReason: { unified: "stop", raw: undefined }, usage },
  ]),
});

/** A stream that asks the framework to run a tool. */
const callTool = (toolName, input) => ({
  stream: convertArrayToReadableStream([
    { type: "stream-start", warnings: [] },
    { type: "tool-call", toolCallId: `call-${Date.now()}`, toolName, input: JSON.stringify(input) },
    { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage },
  ]),
});

/** @returns {import("ai").LanguageModel} */
export function createMockModel() {
  return new MockLanguageModelV4({
    async doStream({ prompt }) {
      // Step 2: a tool just ran, so turn its result into a sentence.
      const last = prompt[prompt.length - 1];
      if (last?.role === "tool") {
        const result = last.content.find((p) => p.type === "tool-result");
        if (result?.toolName === "getOrderStatus") {
          const { orderId, status } = result.output?.value ?? {};
          return say(`Order ${orderId} is ${status}.`);
        }
        return say("Please fill in the form above and I'll book it.");
      }

      // Step 1: read the visitor's message.
      const text = lastText(prompt, "user");
      const orderId = text.match(/\b(\d{4})\b/)?.[1];
      if (/^Submitted form/i.test(text)) return say("Thanks, you're booked! See you soon.");
      if (/book|table|reserve/i.test(text)) return callTool("bookTable", {});
      if (orderId) return callTool("getOrderStatus", { orderId });
      return say('I can check an order (try "where is order 1002?") or book a table (try "book a table").');
    },
  });
}
