import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { parseMultipart } from "./multipart.js";

const BOUNDARY = "----testBoundary123";

/** A fake `IncomingMessage` good enough for `parseMultipart` — it only ever calls `.on("data"
 *  | "end" | "error", ...)`, which a plain `EventEmitter` already provides. `chunks` are emitted
 *  as separate `"data"` events, deliberately more than one, to exercise the "a part boundary can
 *  land across chunk edges" case the real `net.Socket` stream would also produce. */
function fakeRequest(chunks: Buffer[]): IncomingMessage {
  const emitter = new EventEmitter() as unknown as IncomingMessage & EventEmitter;
  (emitter as unknown as { destroy: () => void }).destroy = () => {};
  queueMicrotask(() => {
    for (const chunk of chunks) emitter.emit("data", chunk);
    emitter.emit("end");
  });
  return emitter;
}

/** Builds a real `multipart/form-data` body the way a browser's own `fetch(url, { body:
 *  FormData })` would serialize it — CRLF part boundaries, one blank line between headers and
 *  body, per RFC 2046/7578. */
function buildBody(parts: Array<{ name: string; filename?: string; contentType?: string; value: string | Buffer }>): Buffer {
  const pieces: Buffer[] = [];
  for (const part of parts) {
    let head = `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"`;
    if (part.filename) head += `; filename="${part.filename}"`;
    head += "\r\n";
    if (part.contentType) head += `Content-Type: ${part.contentType}\r\n`;
    head += "\r\n";
    pieces.push(Buffer.from(head, "utf8"));
    pieces.push(Buffer.isBuffer(part.value) ? part.value : Buffer.from(part.value, "utf8"));
    pieces.push(Buffer.from("\r\n", "utf8"));
  }
  pieces.push(Buffer.from(`--${BOUNDARY}--`, "utf8"));
  return Buffer.concat(pieces);
}

describe("parseMultipart", () => {
  it("parses a plain field and a file part", async () => {
    const body = buildBody([
      { name: "request", value: JSON.stringify({ conversationId: "c1" }) },
      { name: "att1", filename: "photo.jpg", contentType: "image/jpeg", value: Buffer.from([1, 2, 3, 4]) },
    ]);
    const result = await parseMultipart(fakeRequest([body]), `multipart/form-data; boundary=${BOUNDARY}`, 1024 * 1024);
    assert.deepEqual(result.fields, { request: JSON.stringify({ conversationId: "c1" }) });
    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].name, "att1");
    assert.equal(result.files[0].filename, "photo.jpg");
    assert.equal(result.files[0].mimeType, "image/jpeg");
    assert.deepEqual([...result.files[0].data], [1, 2, 3, 4]);
  });

  it("handles multiple files and a part boundary split across chunks", async () => {
    const body = buildBody([
      { name: "request", value: "{}" },
      { name: "a", filename: "a.txt", contentType: "text/plain", value: "hello" },
      { name: "b", filename: "b.txt", contentType: "text/plain", value: "world" },
    ]);
    // Split the body at an arbitrary midpoint so a boundary line straddles two "data" events.
    const mid = Math.floor(body.length / 2);
    const result = await parseMultipart(fakeRequest([body.slice(0, mid), body.slice(mid)]), `multipart/form-data; boundary=${BOUNDARY}`, 1024 * 1024);
    assert.equal(result.files.length, 2);
    assert.equal(result.files[0].data.toString("utf8"), "hello");
    assert.equal(result.files[1].data.toString("utf8"), "world");
  });

  it("defaults mimeType to application/octet-stream when a file part omits Content-Type", async () => {
    const body = buildBody([{ name: "f", filename: "f.bin", value: Buffer.from([9]) }]);
    const result = await parseMultipart(fakeRequest([body]), `multipart/form-data; boundary=${BOUNDARY}`, 1024 * 1024);
    assert.equal(result.files[0].mimeType, "application/octet-stream");
  });

  it("rejects once the accumulated body exceeds maxTotalBytes", async () => {
    const body = buildBody([{ name: "f", filename: "big.bin", value: Buffer.alloc(1000) }]);
    await assert.rejects(parseMultipart(fakeRequest([body]), `multipart/form-data; boundary=${BOUNDARY}`, 10), /too large/);
  });

  it("rejects when the Content-Type header has no boundary", async () => {
    await assert.rejects(parseMultipart(fakeRequest([Buffer.from("")]), "multipart/form-data", 1024), /boundary/);
  });
});
