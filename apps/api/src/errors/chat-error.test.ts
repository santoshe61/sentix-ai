import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GENERIC_ERROR_MESSAGE, authError, toChatError } from "./chat-error.js";

/**
 * S2: the widget shows `error.message` to the visitor, so an unclassified exception must never
 * have its own text copied into the `ChatError`. Only errors this package (or a tool author)
 * built on purpose carry their message through.
 */
describe("toChatError (S2)", () => {
  /** Silences and captures the server-side log line so the test output stays clean. */
  function withCapturedLog<T>(fn: () => T): { result: T; logged: unknown[][] } {
    const original = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => void logged.push(args);
    try {
      return { result: fn(), logged };
    } finally {
      console.error = original;
    }
  }

  it("hides the message of an unclassified Error and logs it on the server instead", () => {
    const secret = new Error('connect ECONNREFUSED 10.0.3.7:5432 for user "svc_chat"');
    const { result, logged } = withCapturedLog(() => toChatError(secret));

    assert.equal(result.message, GENERIC_ERROR_MESSAGE);
    assert.equal(result.category, "internal");
    assert.equal(result.retryable, true);
    assert.equal(JSON.stringify(result).includes("ECONNREFUSED"), false, "no part of the detail may reach the client");
    assert.equal(logged.length, 1);
    assert.equal(logged[0][1], secret, "the original error is what gets logged");
  });

  it("hides a thrown non-Error value too", () => {
    const { result } = withCapturedLog(() => toChatError("SELECT * FROM users failed"));
    assert.equal(result.message, GENERIC_ERROR_MESSAGE);
  });

  it("keeps the authored message of a classified error, and does not log it", () => {
    const { result, logged } = withCapturedLog(() => toChatError(authError("unauthenticated", "Please log in first.")));
    assert.equal(result.message, "Please log in first.");
    assert.equal(result.category, "auth");
    assert.equal(logged.length, 0);
  });
});
