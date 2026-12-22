/**
 * Zero-dependency PDF structural recompression — the "text PDF" half of
 * the design doc → "## Attachments" → "### PDFs": "The ones still large after [the
 * skip heuristic] get lighter structural recompression (strip unused objects, recompress
 * embedded raster images)." The scanned/image-PDF *page-rendering* case (the other half of that
 * split) genuinely needs a real PDF-rendering library and stays out of scope here — see
 * `attachment-optimize.ts`'s `shouldAttemptPdfOptimization` doc comment.
 *
 * This module only touches the PDF *container* — its object graph, cross-reference table, and
 * stream compression — never rasterized image content, so it never needs an image/JPEG codec.
 * Two techniques, both purely structural:
 *
 *  1. **Strip unused objects.** A PDF that's been edited/re-saved a few times commonly carries
 *     objects nothing reachable from `/Root` points to any more (orphaned by an editor that
 *     never garbage-collects). A mark-and-sweep from the trailer's `/Root` (and `/Info`) finds
 *     the live set; everything else is dropped when the file is rewritten.
 *  2. **Recompress streams.** Any stream with no `/Filter` (raw, uncompressed — common for
 *     `/Contents` page-content streams from simple generators) gets deflated. Any stream already
 *     `/FlateDecode` gets decompressed and re-deflated, kept only if that's smaller than the
 *     original bytes (recompressing already-compressed data doesn't reliably shrink further, so
 *     this is a strict improvement-or-leave-alone check, same pattern `optimizeImageFile` uses).
 *     Streams using any other filter (`/DCTDecode` JPEG data, `/ASCII85Decode`, filter arrays,
 *     ...) are carried through byte-for-byte untouched — recompressing those would need a real
 *     image codec, exactly the dependency this module exists to avoid needing.
 *
 * Compression itself is `CompressionStream`/`DecompressionStream("deflate")` — standard Web
 * Platform APIs (also present as Node globals, which is what lets this run under `node --test`
 * with no DOM), the same "native browser codec, zero third-party dependency" story
 * `attachment-optimize.ts` already uses for AVIF/WebP image re-encoding.
 *
 * **Safety posture: bail to `null` on anything not confidently understood**, never attempt a
 * best-effort rewrite of a structure this parser doesn't fully model. A corrupted attachment is
 * a much worse outcome than a skipped optimization. In practice this means refusing to touch:
 * encrypted PDFs (`/Encrypt` in the trailer — content is unreadable without the key anyway),
 * incrementally-updated PDFs (a trailer with `/Prev` — merging multiple xref sections/free
 * lists correctly is real additional complexity this module doesn't take on), and PDF 1.5+
 * cross-reference streams / object streams (compact binary xref format, a different parse path
 * this module doesn't implement). All of these are common enough in the wild that "auto" mode
 * bailing on them is expected, not exceptional — see `optimizePdfFile`'s doc comment.
 */

/** A parsed PDF value: the small set of object types PDF syntax actually has. Only what's
 *  needed to find indirect references (for reachability) and stream dict keys (`/Filter`,
 *  `/Length`) — string/name *contents* are kept as raw byte spans, never decoded, since this
 *  module never needs to interpret them semantically. */
type PdfValue =
  | { kind: "ref"; num: number; gen: number }
  | { kind: "dict"; entries: Map<string, PdfValue> }
  | { kind: "array"; items: PdfValue[] }
  | { kind: "raw"; bytes: Bytes }; // number, boolean, null, name, string, literal — verbatim bytes, re-emitted as-is

interface PdfObject {
  num: number;
  value: PdfValue;
  /** Present when this object is a stream (`dict` immediately followed by `stream ... endstream`). */
  stream?: Bytes;
}

interface ParsedPdf {
  objects: Map<number, PdfObject>;
  trailer: Map<string, PdfValue>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("latin1"); // PDF syntax (outside string/stream content) is single-byte-safe ASCII/Latin-1

/** `Uint8Array<ArrayBuffer>`, spelled out once — plain `Uint8Array` defaults its buffer type
 *  parameter to `ArrayBufferLike` (which also covers `SharedArrayBuffer`), and TypeScript's DOM
 *  types require the narrower `ArrayBuffer` form wherever a value crosses into `Blob`/
 *  `CompressionStream` (both used below for zero-dependency deflate/inflate). Every byte buffer
 *  in this module is always freshly allocated (`new Uint8Array(...)`, `.slice()` on another
 *  `Bytes`) or comes from `file.arrayBuffer()`, so it's always genuinely `ArrayBuffer`-backed in
 *  practice — this alias just lets the type system see that. */
type Bytes = Uint8Array<ArrayBuffer>;

/**
 * Attempts full structural recompression of a PDF's bytes. Returns the recompressed bytes if
 * parsing succeeded, every stream was handled, and the result is strictly smaller than the
 * input; returns `null` on any bail condition (see this module's doc comment) or any error
 * along the way — callers must fall back to the original file, never treat `null` as failure to
 * surface to the user.
 *
 * @param input - The original PDF file's bytes.
 */
export async function recompressPdf(input: Bytes): Promise<Bytes | null> {
  try {
    const parsed = parsePdf(input);
    if (!parsed) return null;

    const root = parsed.trailer.get("Root");
    if (!root || root.kind !== "ref") return null; // no valid /Root ref — nothing safe to anchor reachability on

    const reachable = findReachable(parsed.objects, parsed.trailer);
    if (reachable.size === 0) return null;

    // Renumber consecutively (1..K) in ascending original-number order, so the rebuilt xref is a
    // single gapless subsection — simpler and smaller than trying to preserve original numbers
    // with gaps for dropped objects.
    const renumber = new Map<number, number>();
    let next = 1;
    for (const num of [...reachable].sort((a, b) => a - b)) renumber.set(num, next++);

    const recompressedStreams = new Map<number, Bytes>();
    for (const num of reachable) {
      const obj = parsed.objects.get(num);
      if (!obj?.stream) continue;
      const result = await recompressStream(obj.value, obj.stream);
      if (result) recompressedStreams.set(num, result.bytes);
    }

    const output = serializePdf(parsed, reachable, renumber, recompressedStreams);
    return output.length < input.length ? output : null;
  } catch {
    // Any parse/serialize surprise — malformed input, an assumption this module makes that
    // doesn't hold for this particular file, an unsupported construct — bail rather than risk
    // emitting a corrupted PDF.
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

/** Parses the subset of PDF structure this module supports: classic (non-stream) xref, a single
 *  revision (no `/Prev`), no `/Encrypt`. Returns `null` for anything outside that. */
function parsePdf(bytes: Bytes): ParsedPdf | null {
  const text = decoder.decode(bytes);

  const startxrefMatch = lastMatch(text, /startxref\s+(\d+)\s+%%EOF/g);
  if (!startxrefMatch) return null;
  const xrefOffset = Number(startxrefMatch[1]);
  if (!Number.isFinite(xrefOffset) || xrefOffset < 0 || xrefOffset >= bytes.length) return null;

  // Classic xref tables start with the literal keyword "xref" at the offset startxref points to.
  // Anything else there (an indirect object, i.e. a PDF 1.5+ cross-reference *stream*) is a
  // format this module doesn't parse — bail.
  if (text.slice(xrefOffset, xrefOffset + 4) !== "xref") return null;

  const xrefEntries = parseClassicXref(text, xrefOffset);
  if (!xrefEntries) return null;

  const trailerIndex = text.indexOf("trailer", xrefOffset);
  if (trailerIndex === -1) return null;
  const trailerDictStart = text.indexOf("<<", trailerIndex);
  if (trailerDictStart === -1) return null;
  const trailerParse = parseValue(text, trailerDictStart);
  if (!trailerParse || trailerParse.value.kind !== "dict") return null;
  const trailer = trailerParse.value.entries;

  if (trailer.has("Encrypt")) return null; // can't safely rewrite content we can't read
  if (trailer.has("Prev")) return null; // multi-revision file — merging xref sections isn't supported

  const objects = new Map<number, PdfObject>();
  for (const [num, entry] of xrefEntries) {
    if (!entry.inUse) continue;
    const obj = parseIndirectObject(text, bytes, entry.offset, num);
    if (!obj) return null; // any object this parser can't confidently read — bail on the whole file
    objects.set(num, obj);
  }

  return { objects, trailer };
}

/** Finds the last regex match in `text` (used for `startxref`, which — per spec — is the last
 *  thing before EOF; searching from the start and taking the last hit tolerates any earlier
 *  incidental text that happens to look similar inside string/stream content). */
function lastMatch(text: string, re: RegExp): RegExpExecArray | null {
  let last: RegExpExecArray | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) last = m;
  return last;
}

interface XrefEntry {
  offset: number;
  inUse: boolean;
}

/** Parses one or more classic xref subsections starting at `offset` (the `xref` keyword itself),
 *  stopping at the `trailer` keyword. Each subsection is `start count` followed by `count`
 *  20-byte fixed-width entries `"nnnnnnnnnn ggggg n \r\n"` / `"...f \r\n"`. */
function parseClassicXref(text: string, offset: number): Map<number, XrefEntry> | null {
  const entries = new Map<number, XrefEntry>();
  let pos = offset + "xref".length;
  const subsectionHeader = /\s*(\d+)\s+(\d+)\s*/y;

  while (true) {
    // Stop once we've reached "trailer" (skipping whitespace).
    const rest = text.slice(pos);
    const trailerLookahead = /^\s*trailer\b/.exec(rest);
    if (trailerLookahead) break;

    subsectionHeader.lastIndex = pos;
    const header = subsectionHeader.exec(text);
    if (!header || header.index !== pos) return null;
    pos = subsectionHeader.lastIndex;

    const start = Number(header[1]);
    const count = Number(header[2]);
    if (!Number.isFinite(start) || !Number.isFinite(count)) return null;

    for (let i = 0; i < count; i++) {
      const entryText = text.slice(pos, pos + 20);
      const entryMatch = /^(\d{10}) (\d{5}) ([nf])/.exec(entryText);
      if (!entryMatch) return null;
      const num = start + i;
      // A later subsection can supersede an earlier one for the same object number; last write
      // wins, matching how a real xref parser resolves overlapping subsections.
      entries.set(num, { offset: Number(entryMatch[1]), inUse: entryMatch[3] === "n" });
      pos += 20;
    }
  }

  return entries;
}

/** Parses `N G obj <value> [stream\r\n<bytes>\r\nendstream] endobj` at `offset`. `text` and
 *  `bytes` are the same underlying data, decoded and raw respectively — the raw form is needed
 *  to slice stream content without lossy re-encoding through the Latin-1 text view. */
function parseIndirectObject(text: string, bytes: Bytes, offset: number, expectedNum: number): PdfObject | null {
  const header = /^(\d+)\s+(\d+)\s+obj\b/.exec(text.slice(offset));
  if (!header || Number(header[1]) !== expectedNum) return null;
  const valueStart = offset + header[0].length;

  const parsed = parseValue(text, valueStart);
  if (!parsed) return null;

  // A stream's governing dict is immediately followed by the literal keyword "stream"; anything
  // else between the dict and "endobj" means there's no stream body here.
  const afterValue = /^\s*/.exec(text.slice(parsed.end))![0].length;
  const streamKeywordAt = parsed.end + afterValue;
  const hasStream = text.slice(streamKeywordAt, streamKeywordAt + 6) === "stream";

  if (!hasStream) {
    return { num: expectedNum, value: parsed.value };
  }
  if (parsed.value.kind !== "dict") return null; // a stream keyword after a non-dict value is malformed

  // Per spec, "stream" is followed by CRLF or a bare LF (never a bare CR), then the raw bytes.
  let dataStart = streamKeywordAt + 6;
  if (text[dataStart] === "\r" && text[dataStart + 1] === "\n") dataStart += 2;
  else if (text[dataStart] === "\n") dataStart += 1;
  else return null;

  const length = resolveLength(parsed.value.entries);
  if (length === null) return null;
  const dataEnd = dataStart + length;

  // Trust /Length (as most real-world readers do) but sanity-check that "endstream" actually
  // follows shortly after — catches an indirect-reference /Length this parser resolved wrong.
  const endstreamAt = text.indexOf("endstream", dataEnd);
  if (endstreamAt === -1 || endstreamAt - dataEnd > 2) return null;

  return { num: expectedNum, value: parsed.value, stream: bytes.slice(dataStart, dataEnd) };
}

/** Resolves a stream dict's `/Length` to a plain number — only supports a direct integer, not an
 *  indirect reference (resolving a forward reference to another object correctly would need a
 *  two-pass parse this module doesn't do; bailing on indirect /Length is conservative but safe). */
function resolveLength(dict: Map<string, PdfValue>): number | null {
  const lengthValue = dict.get("Length");
  if (!lengthValue || lengthValue.kind !== "raw") return null;
  const n = Number(decoder.decode(lengthValue.bytes).trim());
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Recursive-descent parser for a single PDF value (dict, array, ref, or "everything else" as a
 * raw byte span) starting at `pos`. Returns the parsed value and the position immediately after
 * it, or `null` on anything unrecognized.
 */
function parseValue(text: string, pos: number): { value: PdfValue; end: number } | null {
  pos = skipWhitespaceAndComments(text, pos);
  if (pos >= text.length) return null;

  if (text.startsWith("<<", pos)) return parseDict(text, pos);
  if (text[pos] === "[") return parseArray(text, pos);
  if (text[pos] === "(") return parseLiteralString(text, pos);
  if (text.startsWith("<", pos)) return parseHexStringOrDict(text, pos);

  // Names, numbers, booleans, null, and "N G R" references all start with a token boundary and
  // run to the next whitespace/delimiter — read that token, then decide what it is.
  const tokenMatch = /^[^\s()<>[\]{}/%]+|^\/[^\s()<>[\]{}/%]*/.exec(text.slice(pos));
  if (!tokenMatch) return null;
  const token = tokenMatch[0];
  const tokenEnd = pos + token.length;

  // "N G R" — an indirect reference — is three tokens; only commit to it if the next two tokens
  // actually match, otherwise this is just an integer (an object number or a plain numeric value
  // look identical up to this point).
  if (/^\d+$/.test(token)) {
    const refMatch = /^\s+(\d+)\s+R\b/.exec(text.slice(tokenEnd));
    if (refMatch) {
      return { value: { kind: "ref", num: Number(token), gen: Number(refMatch[1]) }, end: tokenEnd + refMatch[0].length };
    }
  }

  return { value: { kind: "raw", bytes: encoder.encode(token) }, end: tokenEnd };
}

function skipWhitespaceAndComments(text: string, pos: number): number {
  while (pos < text.length) {
    if (/\s/.test(text[pos])) { pos++; continue; }
    if (text[pos] === "%") { // PDF comments run to end-of-line
      const nl = text.indexOf("\n", pos);
      pos = nl === -1 ? text.length : nl + 1;
      continue;
    }
    break;
  }
  return pos;
}

function parseDict(text: string, pos: number): { value: PdfValue; end: number } | null {
  pos += 2; // "<<"
  const entries = new Map<string, PdfValue>();
  while (true) {
    pos = skipWhitespaceAndComments(text, pos);
    if (text.startsWith(">>", pos)) return { value: { kind: "dict", entries }, end: pos + 2 };
    if (text[pos] !== "/") return null; // every dict key must be a name
    const nameMatch = /^\/[^\s()<>[\]{}/%]*/.exec(text.slice(pos));
    if (!nameMatch) return null;
    const key = nameMatch[0].slice(1);
    const valueParsed = parseValue(text, pos + nameMatch[0].length);
    if (!valueParsed) return null;
    entries.set(key, valueParsed.value);
    pos = valueParsed.end;
  }
}

function parseArray(text: string, pos: number): { value: PdfValue; end: number } | null {
  pos += 1; // "["
  const items: PdfValue[] = [];
  while (true) {
    pos = skipWhitespaceAndComments(text, pos);
    if (text[pos] === "]") return { value: { kind: "array", items }, end: pos + 1 };
    const itemParsed = parseValue(text, pos);
    if (!itemParsed) return null;
    items.push(itemParsed.value);
    pos = itemParsed.end;
  }
}

/** `(...)` literal strings — balanced parens, `\)`/`\(` escapes tolerated so an unescaped nested
 *  paren doesn't end the string early. Content is kept as a raw, unparsed byte span (including
 *  the surrounding parens) since this module only ever re-emits it verbatim. */
function parseLiteralString(text: string, pos: number): { value: PdfValue; end: number } | null {
  const start = pos;
  pos += 1; // "("
  let depth = 1;
  while (pos < text.length && depth > 0) {
    if (text[pos] === "\\") { pos += 2; continue; }
    if (text[pos] === "(") depth++;
    else if (text[pos] === ")") depth--;
    pos++;
  }
  if (depth !== 0) return null;
  return { value: { kind: "raw", bytes: encoder.encode(text.slice(start, pos)) }, end: pos };
}

/** `<...>` is a hex string unless it's actually the start of `<<...>>` (a nested dict as a
 *  value), which `parseValue` already special-cased before calling here — so this only ever
 *  handles the hex-string form. */
function parseHexStringOrDict(text: string, pos: number): { value: PdfValue; end: number } | null {
  const end = text.indexOf(">", pos);
  if (end === -1) return null;
  return { value: { kind: "raw", bytes: encoder.encode(text.slice(pos, end + 1)) }, end: end + 1 };
}

// ---------------------------------------------------------------------------------------------
// Reachability
// ---------------------------------------------------------------------------------------------

/** Mark-and-sweep from the trailer's `/Root` (and `/Info`, if present) through every indirect
 *  reference reachable from there — the "strip unused objects" pass. */
function findReachable(objects: Map<number, PdfObject>, trailer: Map<string, PdfValue>): Set<number> {
  const reachable = new Set<number>();
  const queue: number[] = [];

  const seed = (value: PdfValue | undefined) => {
    if (value?.kind === "ref") queue.push(value.num);
  };
  seed(trailer.get("Root"));
  seed(trailer.get("Info"));

  while (queue.length > 0) {
    const num = queue.pop()!;
    if (reachable.has(num)) continue;
    const obj = objects.get(num);
    if (!obj) continue; // a dangling reference — nothing to mark, nothing to walk further
    reachable.add(num);
    walkRefs(obj.value, queue);
  }

  return reachable;
}

function walkRefs(value: PdfValue, queue: number[]): void {
  if (value.kind === "ref") { queue.push(value.num); return; }
  if (value.kind === "dict") { for (const v of value.entries.values()) walkRefs(v, queue); return; }
  if (value.kind === "array") { for (const v of value.items) walkRefs(v, queue); return; }
}

// ---------------------------------------------------------------------------------------------
// Stream recompression
// ---------------------------------------------------------------------------------------------

/** Decides whether/how to recompress one stream's bytes — see this module's doc comment for the
 *  filter-by-filter policy. Returns `null` to mean "leave this stream's bytes exactly as-is"
 *  (an unsupported filter, or recompression didn't help). */
async function recompressStream(dictValue: PdfValue, stream: Bytes): Promise<{ bytes: Bytes } | null> {
  if (dictValue.kind !== "dict") return null;
  const filter = dictValue.entries.get("Filter");

  if (!filter) {
    // No filter at all — raw content. Always safe to deflate; only "fails" (returns null,
    // meaning leave it alone) if deflating somehow doesn't shrink it, which practically never
    // happens for real page-content/text streams but is checked anyway, same guard as below.
    const compressed = await deflate(stream);
    if (compressed.length >= stream.length) return null;
    dictValue.entries.set("Filter", { kind: "raw", bytes: encoder.encode("/FlateDecode") });
    return { bytes: compressed };
  }

  const isFlateDecode = filter.kind === "raw" && decoder.decode(filter.bytes).trim() === "/FlateDecode";
  if (!isFlateDecode) return null; // any other filter (DCTDecode, filter arrays, ...) — leave untouched, no codec for it here

  let raw: Bytes;
  try {
    raw = await inflate(stream);
  } catch {
    return null; // not actually valid deflate data despite the filter name — leave untouched rather than guess
  }
  const recompressed = await deflate(raw);
  return recompressed.length < stream.length ? { bytes: recompressed } : null;
}

/** Deflates `data` via the standard `CompressionStream` Web API — see this module's doc comment
 *  for why this, rather than a bundled deflate implementation, is the zero-dependency choice. */
async function deflate(data: Bytes): Promise<Bytes> {
  return runThroughStream(data, new CompressionStream("deflate"));
}

/** Inflates `data` (the counterpart to `deflate`), used to decompress an existing `/FlateDecode`
 *  stream before re-deflating it. */
async function inflate(data: Bytes): Promise<Bytes> {
  return runThroughStream(data, new DecompressionStream("deflate"));
}

async function runThroughStream(data: Bytes, transform: CompressionStream | DecompressionStream): Promise<Bytes> {
  const input = new Blob([data]).stream().pipeThrough(transform);
  const chunks: Bytes[] = [];
  for await (const chunk of input as unknown as AsyncIterable<Bytes>) chunks.push(chunk);
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------------------------

/** Rebuilds a complete PDF from the reachable object set, with the given renumbering and any
 *  recompressed stream bytes substituted in. Produces a single classic xref section — the
 *  simplest valid structure a rewrite can target, matching what `parsePdf` itself accepts (so
 *  running this module's own output back through it round-trips, exercised by this file's tests). */
function serializePdf(
  parsed: ParsedPdf,
  reachable: Set<number>,
  renumber: Map<number, number>,
  recompressedStreams: Map<number, Bytes>,
): Bytes {
  const chunks: Bytes[] = [];
  let length = 0;
  const push = (bytes: Bytes) => { chunks.push(bytes); length += bytes.length; };

  push(encoder.encode("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")); // header + a binary-marker comment, conventional practice so naive line-based tools don't treat this as a plain-text file

  const offsets = new Map<number, number>();
  for (const oldNum of [...reachable].sort((a, b) => a - b)) {
    const obj = parsed.objects.get(oldNum)!;
    const newNum = renumber.get(oldNum)!;
    offsets.set(newNum, length);

    push(encoder.encode(`${newNum} 0 obj\n`));
    const streamBytes = recompressedStreams.get(oldNum) ?? obj.stream;
    if (obj.stream) {
      // /Length must reflect whichever bytes are actually being written (recompressed or original).
      if (obj.value.kind === "dict") obj.value.entries.set("Length", { kind: "raw", bytes: encoder.encode(String(streamBytes!.length)) });
      push(serializeValue(obj.value, renumber));
      push(encoder.encode("\nstream\n"));
      push(streamBytes!);
      push(encoder.encode("\nendstream"));
    } else {
      push(serializeValue(obj.value, renumber));
    }
    push(encoder.encode("\nendobj\n"));
  }

  const xrefOffset = length;
  const count = renumber.size + 1; // object 0 is the conventional free-list head
  push(encoder.encode(`xref\n0 ${count}\n`));
  push(encoder.encode("0000000000 65535 f \n"));
  for (let newNum = 1; newNum < count; newNum++) {
    const off = offsets.get(newNum)!;
    push(encoder.encode(`${String(off).padStart(10, "0")} 00000 n \n`));
  }

  const oldRoot = parsed.trailer.get("Root") as { kind: "ref"; num: number; gen: number };
  const newRootNum = renumber.get(oldRoot.num);
  if (newRootNum === undefined) throw new Error("Root object was not in the reachable set"); // should be unreachable given findReachable always seeds Root
  const oldInfo = parsed.trailer.get("Info");
  const infoEntry = oldInfo?.kind === "ref" && renumber.has(oldInfo.num) ? ` /Info ${renumber.get(oldInfo.num)} 0 R` : "";

  push(encoder.encode(`trailer\n<< /Size ${count} /Root ${newRootNum} 0 R${infoEntry} >>\nstartxref\n${xrefOffset}\n%%EOF`));

  const out = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}

function serializeValue(value: PdfValue, renumber: Map<number, number>): Bytes {
  switch (value.kind) {
    case "ref": {
      // A reference to an object that got stripped as unreachable (shouldn't happen for
      // anything actually walked by findReachable, but defensively fall back to "null" rather
      // than emit a reference to a nonexistent object number).
      const newNum = renumber.get(value.num);
      return newNum === undefined ? encoder.encode("null") : encoder.encode(`${newNum} 0 R`);
    }
    case "raw":
      return value.bytes;
    case "array": {
      const parts = [encoder.encode("[")];
      value.items.forEach((item, i) => {
        if (i > 0) parts.push(encoder.encode(" "));
        parts.push(serializeValue(item, renumber));
      });
      parts.push(encoder.encode("]"));
      return concat(parts);
    }
    case "dict": {
      const parts = [encoder.encode("<<")];
      for (const [key, v] of value.entries) {
        parts.push(encoder.encode(` /${key} `));
        parts.push(serializeValue(v, renumber));
      }
      parts.push(encoder.encode(" >>"));
      return concat(parts);
    }
  }
}

function concat(parts: Bytes[]): Bytes {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) { out.set(p, pos); pos += p.length; }
  return out;
}
