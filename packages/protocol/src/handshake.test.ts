import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeHandshake, decodeHandshake, VERSION_PREFIX_BYTES, type HandshakeInfo } from "./handshake.js";

const sample: HandshakeInfo = {
  version: "1.2.3",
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
    version: "0.0.0",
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

test("encodeHandshake/decodeHandshake: a prerelease or build tag is dropped, a non-version becomes 0.0.0", () => {
  assert.equal(decodeHandshake(encodeHandshake({ ...sample, version: "0.3.0-beta.1" })).version, "0.3.0");
  assert.equal(decodeHandshake(encodeHandshake({ ...sample, version: "not a version" })).version, "0.0.0");
});

test("encodeHandshake: a part larger than uint16 is clamped instead of throwing", () => {
  assert.equal(decodeHandshake(encodeHandshake({ ...sample, version: "70000.1.2" })).version, "65535.1.2");
});

// The widget version check (apps/ui/src/version-check.ts) reads these first bytes on its own, with
// no imports, so this layout must never change. If this test fails, do not edit the expected bytes:
// fix the encoder, or every deployed widget stops warning about version mismatches.
test("encodeHandshake: the version prefix is frozen (golden bytes)", () => {
  const MASK = 0xa5;
  const unmasked = Array.from(encodeHandshake({ ...sample, version: "1.2.3" }).slice(0, VERSION_PREFIX_BYTES), (b) => b ^ MASK);
  // Byte 0 is the schema version; then major, minor, patch as little-endian uint16.
  assert.deepEqual(unmasked.slice(1), [1, 0, 2, 0, 3, 0]);
  assert.equal(VERSION_PREFIX_BYTES, 7);
});

test("encodeHandshake: the prefix stays readable on its own, while the full decoder refuses a truncated body", () => {
  const MASK = 0xa5;
  const truncated = encodeHandshake({ ...sample, version: "4.5.6" }).slice(0, VERSION_PREFIX_BYTES);
  const read = (offset: number) => (truncated[offset] ^ MASK) | ((truncated[offset + 1] ^ MASK) << 8);
  assert.deepEqual([read(1), read(3), read(5)], [4, 5, 6]);
  assert.throws(() => decodeHandshake(truncated));
});
