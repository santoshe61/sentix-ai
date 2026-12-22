import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import { optimizeAttachment, shouldAttemptPdfOptimization } from "./attachment-optimize.js";

/**
 * `optimizeImageFile` needs `<canvas>`/`createImageBitmap`, so it's exercised manually in a
 * browser (`apps/ui/src/dev-main.ts`) rather than here — this suite covers the one pure,
 * DOM-free piece: the size-heuristic decision. See `attachment-optimize.ts`'s doc comment for
 * why the decision and the actual recompression are deliberately split.
 */
describe("shouldAttemptPdfOptimization", () => {
  const smallPdf = new File([new Uint8Array(100 * 1024)], "small.pdf", { type: "application/pdf" });
  const bigPdf = new File([new Uint8Array(2 * 1024 * 1024)], "big.pdf", { type: "application/pdf" });

  it("mode 'never' always skips, regardless of size", () => {
    assert.equal(shouldAttemptPdfOptimization(bigPdf, "never"), false);
  });

  it("mode 'always' always attempts, regardless of size", () => {
    assert.equal(shouldAttemptPdfOptimization(smallPdf, "always"), true);
  });

  it("mode 'auto' skips small files and attempts large ones", () => {
    assert.equal(shouldAttemptPdfOptimization(smallPdf, "auto"), false);
    assert.equal(shouldAttemptPdfOptimization(bigPdf, "auto"), true);
  });

  it("defaults to 'auto' when no mode is passed", () => {
    assert.equal(shouldAttemptPdfOptimization(smallPdf), false);
    assert.equal(shouldAttemptPdfOptimization(bigPdf), true);
  });
});

/** A minimal, valid, real PDF whose content stream `pdf-recompress.ts` can genuinely shrink
 *  (uncompressed, long, repetitive) — independent of `pdf-recompress.test.ts`'s own builder, so
 *  a change to one can't silently break the other. Used below so "did the built-in optimizer
 *  actually run" is something these tests can observe directly (file got smaller), rather than
 *  something they'd have to trust a mock for. */
function buildRecompressiblePdf(): File {
  const encoder = new TextEncoder();
  const content = encoder.encode("BT /F1 12 Tf 72 720 Td (Hello World) Tj ET\n".repeat(50));
  const objects = [
    { num: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
    { num: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    { num: 3, dict: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >>" },
    { num: 4, dict: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
    { num: 5, dict: `<< /Length ${content.length} >>`, stream: content },
  ];

  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  push("%PDF-1.4\n");
  const offsets = new Map<number, number>();
  for (const obj of objects) {
    offsets.set(obj.num, length);
    push(`${obj.num} 0 obj\n${obj.dict}`);
    if (obj.stream) { push("\nstream\n"); push(obj.stream); push("\nendstream"); }
    push("\nendobj\n");
  }
  const xrefOffset = length;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (let n = 1; n <= 5; n++) push(`${String(offsets.get(n)).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const out = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return new File([out], "test.pdf", { type: "application/pdf" });
}

describe("optimizeAttachment", () => {
  it("with no attachmentCompressor configured, runs the built-in optimizer only", async () => {
    const pdf = buildRecompressiblePdf();
    const result = await optimizeAttachment(pdf, { enabled: true, optimizePdfs: "always" });
    assert.ok(result.file.size < pdf.size, "the built-in PDF recompression should still run");
    assert.equal(result.original?.file, pdf, "the true original should be retained since the file actually changed");
  });

  it("passes through untouched for a file type neither built-in nor a configured compressor handles", async () => {
    const textFile = new File(["hello"], "note.txt", { type: "text/plain" });
    const result = await optimizeAttachment(textFile, { enabled: true });
    assert.equal(result.file, textFile);
    assert.equal(result.original, undefined, "nothing changed, so there's nothing to retain");
  });

  it("compress() returning the same File instance (decline) falls through to the built-in", async () => {
    const pdf = buildRecompressiblePdf();
    const config: AttachmentsFeatureConfig = {
      enabled: true,
      optimizePdfs: "always",
      attachmentCompressor: { compress: async (file) => file }, // literal decline — returns its own argument
    };
    const result = await optimizeAttachment(pdf, config);
    assert.ok(result.file.size < pdf.size, "declining should still let the built-in run");
  });

  it("compress() rejecting is treated the same as declining — falls through to the built-in", async () => {
    const pdf = buildRecompressiblePdf();
    const config: AttachmentsFeatureConfig = {
      enabled: true,
      optimizePdfs: "always",
      attachmentCompressor: { compress: async () => { throw new Error("boom"); } },
    };
    const result = await optimizeAttachment(pdf, config);
    assert.ok(result.file.size < pdf.size, "a rejected compress() should still let the built-in run");
  });

  it("compress() that never settles times out and falls through to the built-in", async () => {
    const pdf = buildRecompressiblePdf();
    const config: AttachmentsFeatureConfig = {
      enabled: true,
      optimizePdfs: "always",
      attachmentCompressor: { compress: () => new Promise<File>(() => {}), timeoutMs: 10 },
    };
    const result = await optimizeAttachment(pdf, config);
    assert.ok(result.file.size < pdf.size, "a compress() that never settles should still let the built-in run, after the timeout");
  });

  it("override defaults to true — a genuinely different result from compress() is used as-is, built-in does not run on top", async () => {
    const pdf = buildRecompressiblePdf();
    // A new File instance (different reference from `pdf`) but with the *original*, still
    // fully-recompressible bytes — if the built-in ran on top of this, it would shrink further.
    const customized = new File([pdf], "customized.pdf", { type: "application/pdf" });
    const config: AttachmentsFeatureConfig = {
      enabled: true,
      optimizePdfs: "always",
      attachmentCompressor: { compress: async () => customized },
    };
    const result = await optimizeAttachment(pdf, config);
    assert.equal(result.file, customized, "override:true (default) should use compress()'s result directly");
    assert.equal(result.original?.file, pdf, "the true original (what the user picked) should still be retained");
  });

  it("override: false chains — the built-in still runs on top of compress()'s result", async () => {
    const pdf = buildRecompressiblePdf();
    const customized = new File([pdf], "customized.pdf", { type: "application/pdf" });
    const config: AttachmentsFeatureConfig = {
      enabled: true,
      optimizePdfs: "always",
      attachmentCompressor: { compress: async () => customized, override: false },
    };
    const result = await optimizeAttachment(pdf, config);
    assert.notEqual(result.file, customized);
    assert.ok(result.file.size < customized.size, "the built-in should have recompressed compress()'s output further");
    assert.equal(result.original?.file, pdf, "still the true original, not compress()'s intermediate output");
  });
});
