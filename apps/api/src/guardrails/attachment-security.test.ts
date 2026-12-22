import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentMetadata } from "@sentix-ai/protocol";
import type { AttachmentInput } from "@sentix-ai/types";
import { verifyAttachments } from "./attachment-security.js";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_MAGIC = [0xff, 0xd8, 0xff, 0xe0];

/** A minimal, structurally real PNG: signature + an IHDR chunk declaring the given dimensions
 *  (the rest of a real PNG — IDAT/IEND — isn't needed, `extractPngDimensions` only reads the
 *  fixed IHDR offset). */
function buildPng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set(PNG_MAGIC, 0);
  bytes.set([0, 0, 0, 13], 8); // IHDR chunk length (13), big-endian
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function metadata(overrides: Partial<AttachmentMetadata> = {}): AttachmentMetadata {
  return { id: "a1", filename: "photo.png", mimeType: "image/png", size: 24, ...overrides };
}

function input(data: Uint8Array, overrides: Partial<AttachmentInput> = {}): AttachmentInput {
  return { filename: "photo.png", mimeType: "image/png", size: data.length, data, ...overrides };
}

describe("verifyAttachments — verifyIntegrity", () => {
  it("passes a well-formed attachment whose declared metadata matches its actual bytes", async () => {
    const data = buildPng(100, 100);
    const result = await verifyAttachments([metadata({ size: data.length })], new Map([["a1", input(data)]]), undefined);
    assert.equal(result.ok, true);
  });

  it("rejects when the declared size doesn't match the actual received size", async () => {
    const data = buildPng(100, 100);
    const result = await verifyAttachments([metadata({ size: 999 })], new Map([["a1", input(data)]]), undefined);
    assert.equal(result.ok, false);
    assert.match(result.reason!, /declared size .* does not match/);
  });

  it("rejects when the declared mimeType doesn't match the actual magic bytes", async () => {
    const fakeJpegBytes = new Uint8Array(JPEG_MAGIC); // real JPEG signature, but declared as PNG below
    const result = await verifyAttachments(
      [metadata({ mimeType: "image/png", size: fakeJpegBytes.length })],
      new Map([["a1", input(fakeJpegBytes, { mimeType: "image/png" })]]),
      undefined,
    );
    assert.equal(result.ok, false);
    assert.match(result.reason!, /does not match the file's actual content/);
  });

  it("accepts a correctly-declared JPEG (no dimension check attempted without an `original`)", async () => {
    const data = new Uint8Array([...JPEG_MAGIC, 1, 2, 3]);
    const result = await verifyAttachments(
      [metadata({ mimeType: "image/jpeg", size: data.length })],
      new Map([["a1", input(data, { mimeType: "image/jpeg" })]]),
      undefined,
    );
    assert.equal(result.ok, true);
  });

  it("rejects when the received file's actual dimensions exceed the claimed original's", async () => {
    const data = buildPng(4000, 3000); // bigger than the claimed original below — inconsistent
    const result = await verifyAttachments(
      [metadata({ size: data.length, original: { size: 999999, width: 1920, height: 1080, format: "image/png" } })],
      new Map([["a1", input(data)]]),
      undefined,
    );
    assert.equal(result.ok, false);
    assert.match(result.reason!, /exceed what was declared for its original/);
  });

  it("accepts when the received file's dimensions are within the claimed original's", async () => {
    const data = buildPng(800, 600);
    const result = await verifyAttachments(
      [metadata({ size: data.length, original: { size: 999999, width: 1920, height: 1080, format: "image/png" } })],
      new Map([["a1", input(data)]]),
      undefined,
    );
    assert.equal(result.ok, true);
  });

  it("rejects when a declared attachment has no matching received file at all", async () => {
    const result = await verifyAttachments([metadata()], new Map(), undefined);
    assert.equal(result.ok, false);
    assert.match(result.reason!, /no matching file was received/);
  });

  it("skips the integrity check entirely when verifyIntegrity: false", async () => {
    const result = await verifyAttachments([metadata({ size: 999 })], new Map([["a1", input(buildPng(1, 1))]]), { verifyIntegrity: false });
    assert.equal(result.ok, true);
  });

  it("doesn't magic-byte-check a mimeType outside its known set — only the size is verified", async () => {
    const data = new Uint8Array([1, 2, 3, 4]);
    const result = await verifyAttachments(
      [metadata({ mimeType: "text/plain", size: data.length })],
      new Map([["a1", input(data, { mimeType: "text/plain" })]]),
      undefined,
    );
    assert.equal(result.ok, true);
  });
});

describe("verifyAttachments — scanAttachment", () => {
  it("rejects when the configured scanner flags the attachment", async () => {
    const data = buildPng(10, 10);
    const result = await verifyAttachments(
      [metadata({ size: data.length })],
      new Map([["a1", input(data)]]),
      { scanAttachment: async () => ({ clean: false, reason: "Matched a known signature" }) },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "Matched a known signature");
  });

  it("accepts when the configured scanner reports the attachment clean", async () => {
    const data = buildPng(10, 10);
    const result = await verifyAttachments(
      [metadata({ size: data.length })],
      new Map([["a1", input(data)]]),
      { scanAttachment: async () => ({ clean: true }) },
    );
    assert.equal(result.ok, true);
  });

  it("fails open (accepts) when the scanner throws", async () => {
    const data = buildPng(10, 10);
    const result = await verifyAttachments(
      [metadata({ size: data.length })],
      new Map([["a1", input(data)]]),
      { scanAttachment: async () => { throw new Error("scanner unreachable"); } },
    );
    assert.equal(result.ok, true);
  });

  it("only calls scanAttachment after verifyIntegrity has already passed", async () => {
    let scanCalled = false;
    const result = await verifyAttachments(
      [metadata({ size: 999 })], // wrong size — integrity should fail first
      new Map([["a1", input(buildPng(1, 1))]]),
      { scanAttachment: async () => { scanCalled = true; return { clean: true }; } },
    );
    assert.equal(result.ok, false);
    assert.equal(scanCalled, false);
  });
});
