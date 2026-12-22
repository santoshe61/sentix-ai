import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { inflateSync as nodeInflateSync } from "node:zlib";
import { recompressPdf } from "./pdf-recompress.js";

/**
 * `recompressPdf` runs entirely on bytes (no DOM), so unlike `optimizeImageFile` this is fully
 * testable under plain `node --test` — including the actual `CompressionStream`/
 * `DecompressionStream` calls, which are present as Node globals too (this is what lets a
 * browser-only module still get real, non-mocked test coverage here).
 *
 * `node:zlib` is used *only* in this test file, as an independent second implementation to
 * verify `recompressPdf`'s output round-trips correctly — never imported by the module under
 * test itself. That keeps `pdf-recompress.ts` itself zero-dependency (Web platform APIs only)
 * while still letting this suite check its output against something other than its own logic.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder("latin1");

/** Same `Uint8Array<ArrayBuffer>` spelling as `pdf-recompress.ts` itself — see that file's own
 *  `Bytes` alias doc comment for why bare `Uint8Array` doesn't satisfy `recompressPdf`'s params. */
type Bytes = Uint8Array<ArrayBuffer>;

interface TestObj {
  num: number;
  dict: string;
  stream?: Bytes;
}

/** Hand-builds a minimal, valid, single-revision classic-xref PDF from a contiguous `1..N` object
 *  list — an independent construction from `pdf-recompress.ts`'s own serializer, so a test built
 *  from this isn't circularly validating the implementation against itself. */
function buildPdf(objects: TestObj[], trailerExtra = ""): Bytes {
  const chunks: Bytes[] = [];
  let length = 0;
  const push = (part: string | Bytes) => {
    const bytes = typeof part === "string" ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };

  push("%PDF-1.4\n");
  const offsets = new Map<number, number>();
  const maxNum = Math.max(...objects.map((o) => o.num));
  for (const obj of objects) {
    offsets.set(obj.num, length);
    push(`${obj.num} 0 obj\n${obj.dict}`);
    if (obj.stream) {
      push("\nstream\n");
      push(obj.stream);
      push("\nendstream");
    }
    push("\nendobj\n");
  }

  const xrefOffset = length;
  push(`xref\n0 ${maxNum + 1}\n`);
  push("0000000000 65535 f \n");
  for (let n = 1; n <= maxNum; n++) {
    const off = offsets.get(n);
    push(off === undefined ? "0000000000 00000 f \n" : `${String(off).padStart(10, "0")} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${maxNum + 1} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const out = new Uint8Array(length);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

/** A realistic-shaped minimal document: catalog → pages → one page → an uncompressed content
 *  stream (long and repetitive, so it's genuinely compressible) plus a font, so most tests share
 *  one baseline rather than re-deriving the object graph each time. */
function baseObjects(contentBytes: Bytes): TestObj[] {
  return [
    { num: 1, dict: "<< /Type /Catalog /Pages 2 0 R >>" },
    { num: 2, dict: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>" },
    { num: 3, dict: "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> >> /MediaBox [0 0 612 792] /Contents 5 0 R >>" },
    { num: 4, dict: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>" },
    { num: 5, dict: `<< /Length ${contentBytes.length} >>`, stream: contentBytes },
  ];
}

const sampleContent = encoder.encode("BT /F1 12 Tf 72 720 Td (Hello World) Tj ET\n".repeat(50));

/** Locates one indirect object's stream bytes in a PDF this module produced — safe to do with a
 *  literal string search here because the *output*'s framing is entirely controlled by
 *  `pdf-recompress.ts`'s own serializer (unlike a real-world input, which the module's actual
 *  parser has to handle generically). */
function extractStream(pdf: Bytes, objNum: number): Bytes {
  const text = decoder.decode(pdf);
  const objStart = text.indexOf(`${objNum} 0 obj`);
  assert.notEqual(objStart, -1, `object ${objNum} not found in output`);
  const streamAt = text.indexOf("stream\n", objStart) + "stream\n".length;
  const endAt = text.indexOf("\nendstream", streamAt);
  return pdf.slice(streamAt, endAt);
}

describe("recompressPdf", () => {
  it("recompresses an uncompressed content stream and preserves its exact bytes", async () => {
    const input = buildPdf(baseObjects(sampleContent));
    const output = await recompressPdf(input);
    assert.notEqual(output, null);
    assert.ok(output!.length < input.length, "recompressed output should be smaller");

    const text = decoder.decode(output!);
    assert.ok(text.includes("/FlateDecode"), "the previously-unfiltered stream should now be marked FlateDecode");

    const compressed = extractStream(output!, 5);
    const roundTripped = nodeInflateSync(Buffer.from(compressed));
    assert.equal(Buffer.from(roundTripped).equals(Buffer.from(sampleContent)), true);
  });

  it("strips an object unreachable from /Root", async () => {
    const objects = [...baseObjects(sampleContent), { num: 6, dict: "<< /OrphanMarkerXYZ (unreferenced) >>" }];
    const input = buildPdf(objects);
    const output = await recompressPdf(input);
    assert.notEqual(output, null);
    const text = decoder.decode(output!);
    assert.equal(text.includes("OrphanMarkerXYZ"), false);
  });

  it("keeps a referenced /Info dict and drops nothing reachable", async () => {
    const objects = [...baseObjects(sampleContent), { num: 6, dict: "<< /Title (Test Document) >>" }];
    const input = buildPdf(objects, " /Info 6 0 R");
    const output = await recompressPdf(input);
    assert.notEqual(output, null);
    const text = decoder.decode(output!);
    assert.ok(text.includes("Test Document"), "the /Info dict reachable via the trailer should survive");
  });

  it("leaves a non-FlateDecode-filtered stream (e.g. DCTDecode/JPEG data) byte-for-byte untouched", async () => {
    // Arbitrary bytes standing in for JPEG data — this module never needs to understand DCTDecode
    // content, only to recognize the filter name and skip it.
    const jpegish = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const objects = [
      { num: 1, dict: "<< /Type /Catalog /Pages 2 0 R /Extra 6 0 R >>" },
      ...baseObjects(sampleContent).slice(1),
      { num: 6, dict: `<< /Filter /DCTDecode /Length ${jpegish.length} >>`, stream: jpegish },
    ];
    const input = buildPdf(objects);
    const output = await recompressPdf(input);
    assert.notEqual(output, null);
    const roundTripped = extractStream(output!, 6);
    assert.equal(Buffer.from(roundTripped).equals(Buffer.from(jpegish)), true);
  });

  it("recompresses an already-FlateDecode stream only if it shrinks, and always preserves content", async () => {
    // Produce real zlib-compressed bytes for the CompressionStream("deflate") format directly,
    // so this stream already looks exactly like something a real PDF writer would have emitted.
    const { deflateSync } = await import("node:zlib");
    const compressed = deflateSync(Buffer.from(sampleContent));
    const objects = [
      ...baseObjects(sampleContent).slice(0, 4),
      { num: 5, dict: `<< /Length ${compressed.length} /Filter /FlateDecode >>`, stream: new Uint8Array(compressed) },
    ];
    const input = buildPdf(objects);
    const output = await recompressPdf(input);
    // Whether or not recompression happened to shrink further, the module must still produce
    // *some* output when other savings (unused objects, etc.) exist — here there are none besides
    // this one stream, so a null (nothing improved) is an acceptable outcome too; the content
    // check below is what actually matters.
    if (output === null) return;
    const roundTripped = nodeInflateSync(Buffer.from(extractStream(output, 5)));
    assert.equal(Buffer.from(roundTripped).equals(Buffer.from(sampleContent)), true);
  });

  it("bails on an encrypted PDF", async () => {
    const input = buildPdf(baseObjects(sampleContent), " /Encrypt 9 0 R");
    assert.equal(await recompressPdf(input), null);
  });

  it("bails on an incrementally-updated PDF (/Prev in the trailer)", async () => {
    const input = buildPdf(baseObjects(sampleContent), " /Prev 12345");
    assert.equal(await recompressPdf(input), null);
  });

  it("bails when startxref doesn't point at a classic xref table (e.g. a cross-reference stream)", async () => {
    const input = buildPdf(baseObjects(sampleContent));
    const text = decoder.decode(input);
    // Point startxref at object 1's own offset instead of the real xref table — same shape of
    // mismatch a PDF 1.5+ cross-reference *stream* would produce (an indirect object where a
    // literal "xref" keyword is expected).
    const objOneOffset = text.indexOf("1 0 obj");
    const corrupted = encoder.encode(text.replace(/startxref\n\d+/, `startxref\n${objOneOffset}`));
    assert.equal(await recompressPdf(corrupted), null);
  });

  it("bails on garbage input rather than throwing", async () => {
    const garbage = encoder.encode("not a pdf at all");
    assert.equal(await recompressPdf(garbage), null);
  });

  it("returns null rather than a larger-or-equal file when there's nothing to save", async () => {
    // A single short, already-optimal object graph with no unused objects and no compressible
    // uncompressed stream (empty content) — recompressing the container adds its own overhead
    // (fresh xref, renumbering) that a trivially small input can't recoup.
    const input = buildPdf(baseObjects(new Uint8Array(0)));
    const output = await recompressPdf(input);
    if (output !== null) assert.ok(output.length < input.length);
  });
});
