import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeHandshake, decodeHandshake, type HandshakeInfo } from "./handshake.js";

const sample: HandshakeInfo = {
  maxUserInputTokens: 2000,
  maxResponseTokens: 1024,
  turnBudgetMs: 60_000,
  maxAttachmentRequestBytes: 25 * 1024 * 1024,
  attachmentsEnabled: true,
  moderationEnabled: true,
  topicScopeConfigured: false,
  serverHeldHistory: false,
};

test("encodeHandshake/decodeHandshake: round-trips every field", () => {
  assert.deepEqual(decodeHandshake(encodeHandshake(sample)), sample);
});

test("encodeHandshake/decodeHandshake: boundary values (0, all flags on)", () => {
  const boundary: HandshakeInfo = {
    maxUserInputTokens: 0,
    maxResponseTokens: 0,
    turnBudgetMs: 0,
    maxAttachmentRequestBytes: 0,
    attachmentsEnabled: true,
    moderationEnabled: true,
    topicScopeConfigured: true,
    serverHeldHistory: true,
  };
  assert.deepEqual(decodeHandshake(encodeHandshake(boundary)), boundary);
});

test("encodeHandshake/decodeHandshake: a large uint32 field round-trips", () => {
  const large: HandshakeInfo = { ...sample, maxAttachmentRequestBytes: 0xffffffff };
  assert.deepEqual(decodeHandshake(encodeHandshake(large)), large);
});

test("encodeHandshake: output is masked, not raw recognizable numbers", () => {
  const encoded = encodeHandshake(sample);
  // The un-masked schema-version byte would be 1 at offset 0 — confirm the wire byte isn't
  // literally 1 (i.e. masking actually happened, not a no-op).
  assert.notEqual(encoded[0], 1);
});

test("decodeHandshake: wrong length throws rather than returning bad data", () => {
  assert.throws(() => decodeHandshake(new Uint8Array(4)));
});

test("decodeHandshake: unknown schema version throws rather than misreading a future layout", () => {
  const encoded = encodeHandshake(sample);
  // Flip the (masked) version byte to something that won't unmask back to the current version.
  const tampered = new Uint8Array(encoded);
  tampered[0] = tampered[0] ^ 0xff;
  assert.throws(() => decodeHandshake(tampered));
});
