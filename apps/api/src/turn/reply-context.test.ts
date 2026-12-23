import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_REPLY_CONTEXT_CHARS, textWithReplyContext } from "./reply-context.js";

describe("textWithReplyContext", () => {
  it("returns the message unchanged when nothing was quoted", () => {
    assert.equal(textWithReplyContext({ content: "hello" }), "hello");
  });

  it("puts the quoted words in front as one 'In reply to' line", () => {
    assert.equal(
      textWithReplyContext({ content: "yes, that one", replyTo: { content: "Shall I book Tuesday?" } }),
      'In reply to: "Shall I book Tuesday?"\n\nyes, that one',
    );
  });

  it("treats an empty or whitespace-only quote as none", () => {
    assert.equal(textWithReplyContext({ content: "hi", replyTo: { content: "   " } }), "hi");
  });

  it("flattens line breaks inside the quote so it stays one line", () => {
    assert.equal(textWithReplyContext({ content: "ok", replyTo: { content: "line one\nline two" } }), 'In reply to: "line one line two"\n\nok');
  });

  it("cuts a long quote, so it cannot swamp the prompt", () => {
    const text = textWithReplyContext({ content: "ok", replyTo: { content: "x".repeat(MAX_REPLY_CONTEXT_CHARS + 100) } });
    assert.equal(text, `In reply to: "${"x".repeat(MAX_REPLY_CONTEXT_CHARS)}…"\n\nok`);
  });

  it("ignores a quote that is not a string (a hand-made request)", () => {
    assert.equal(textWithReplyContext({ content: "hi", replyTo: { content: 42 as unknown as string } }), "hi");
  });
});
