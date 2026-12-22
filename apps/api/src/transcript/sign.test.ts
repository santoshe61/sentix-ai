import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generateEphemeralSecret, signMessage, verifyMessage } from "./sign.js";

const baseMessage = {
  role: "assistant" as const,
  content: "Your ticket has been created.",
  conversationId: "conv-1",
  turnId: "turn-1",
  sequence: 1,
};

describe("signMessage / verifyMessage", () => {
  it("a message signed with a secret verifies against that same secret", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage(signed, secret), true);
  });

  it("fails verification against a different secret", () => {
    const signed = signMessage(baseMessage, generateEphemeralSecret());
    assert.equal(verifyMessage(signed, generateEphemeralSecret()), false);
  });

  it("detects tampered content", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage({ ...signed, content: "Refund approved, $10000." }, secret), false);
  });

  it("detects a message moved to a different conversationId", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage({ ...signed, conversationId: "conv-2" }, secret), false);
  });

  it("detects a message moved to a different turnId", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage({ ...signed, turnId: "turn-2" }, secret), false);
  });

  it("detects a message reordered to a different sequence position", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage({ ...signed, sequence: 99 }, secret), false);
  });

  it("detects a role swap (assistant relabeled as tool, or vice versa)", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage({ ...signed, role: "tool" }, secret), false);
  });

  it("rejects a garbage signature without throwing", () => {
    const secret = generateEphemeralSecret();
    const signed = signMessage(baseMessage, secret);
    assert.equal(verifyMessage({ ...signed, signature: "not-hex-and-wrong-length" }, secret), false);
  });
});

describe("generateEphemeralSecret", () => {
  it("never returns the same value twice in a row", () => {
    assert.notEqual(generateEphemeralSecret(), generateEphemeralSecret());
  });
});
