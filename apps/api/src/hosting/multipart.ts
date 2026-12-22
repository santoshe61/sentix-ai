import type { IncomingMessage } from "node:http";

/** One `multipart/form-data` part with `filename` present — i.e. an actual uploaded file, not
 *  a plain form field. `name` is the field name from its `Content-Disposition` header, which
 *  the frontend sets to the attachment's `AttachmentMetadata.id` (`fetch-transport.ts`) so the
 *  backend can match bytes back to metadata by a simple lookup. */
export interface MultipartFile {
  name: string;
  filename: string;
  /** From the part's own `Content-Type` header — client-declared, not verified here (same
   *  "UX only, not security" trust boundary as everywhere else client-declared MIME types
   *  appear in this codebase). Falls back to `application/octet-stream` when the part omits it,
   *  same as the HTTP spec's own default. */
  mimeType: string;
  data: Buffer;
}

export interface ParsedMultipart {
  /** Non-file fields, keyed by `name` — this request shape only ever uses one, `"request"`
   *  (the turn's JSON body, alongside the file parts), but the parser stays general. */
  fields: Record<string, string>;
  files: MultipartFile[];
}

/**
 * A minimal, zero-dependency `multipart/form-data` reader — consistent with `CLAUDE.md`'s
 * "almost no external dependencies" rule (no `busboy`/`formidable`/etc.), and this repo's own
 * precedent for hand-rolled parsing at this layer (`mounted-adapter.ts`'s own `readJsonBody`,
 * `web-channel.ts`'s SSE-style frame writer).
 *
 * Bounded, not streaming-to-disk: reads the whole request into memory up to `maxTotalBytes`,
 * aborting the request the moment that ceiling is crossed — the same shape `readJsonBody`
 * already uses, just with a much larger ceiling since real files are expected here. This
 * satisfies the design doc → "## Attachments"'s actual requirement ("must not require
 * buffering an *arbitrarily large* upload fully into memory") without needing true
 * incremental-parse-while-streaming complexity — a hard size cap is what makes "arbitrarily
 * large" impossible in the first place. `processAttachment` handlers get the full file's bytes
 * as a `Uint8Array` either way (`AttachmentInput.data`), so some in-memory buffering per file is
 * unavoidable regardless of parsing strategy.
 *
 * Not a general-purpose multipart parser: assumes well-formed `Content-Disposition: form-data;
 * name="..."[; filename="..."]` headers (what every browser's own `FormData`/`fetch` produces,
 * which is the only client this endpoint needs to support) and CRLF part boundaries per RFC
 * 2046/7578. A malformed body throws rather than best-effort recovering.
 */
export function parseMultipart(req: IncomingMessage, contentType: string, maxTotalBytes: number): Promise<ParsedMultipart> {
  const boundary = extractBoundary(contentType);
  if (!boundary) {
    return Promise.reject(new Error("multipart/form-data request missing a boundary"));
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxTotalBytes) {
        reject(new Error(`Request body too large (over ${maxTotalBytes} bytes)`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve(splitParts(Buffer.concat(chunks), boundary));
      } catch (caught) {
        reject(caught);
      }
    });
    req.on("error", reject);
  });
}

/** `Content-Type: multipart/form-data; boundary=----WebKitFormBoundary...` — the delimiter
 *  every part is separated by is `--` + this value, per RFC 2046 §5.1.1. */
function extractBoundary(contentType: string): string | undefined {
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  return match ? (match[1] ?? match[2])?.trim() : undefined;
}

const CRLF = "\r\n";

function splitParts(body: Buffer, boundary: string): ParsedMultipart {
  const delimiter = Buffer.from(`--${boundary}`);
  const fields: Record<string, string> = {};
  const files: MultipartFile[] = [];

  let cursor = body.indexOf(delimiter);
  if (cursor === -1) throw new Error("multipart/form-data request has no boundary delimiters");

  while (true) {
    cursor += delimiter.length;
    // The delimiter immediately followed by "--" marks the end of the whole body — a normal
    // part instead continues with CRLF then its headers.
    if (body.slice(cursor, cursor + 2).toString("latin1") === "--") break;
    if (body.slice(cursor, cursor + 2).toString("latin1") === CRLF) cursor += 2;

    const nextDelimiter = body.indexOf(delimiter, cursor);
    if (nextDelimiter === -1) throw new Error("multipart/form-data request truncated mid-part");

    // This part's own content runs up to the CRLF immediately before the next delimiter — every
    // part (per RFC 2046) ends with a trailing CRLF that belongs to the boundary line, not the
    // part's own data.
    const partEnd = nextDelimiter - 2;
    const headerEnd = body.indexOf(`${CRLF}${CRLF}`, cursor);
    if (headerEnd === -1 || headerEnd > partEnd) throw new Error("multipart/form-data part missing header/body separator");

    const headerBlock = body.slice(cursor, headerEnd).toString("utf8");
    const partBody = body.slice(headerEnd + 4, partEnd);

    const disposition = headerBlock.match(/content-disposition:\s*form-data;([^\r\n]*)/i)?.[1] ?? "";
    const name = disposition.match(/name="([^"]*)"/i)?.[1];
    const filename = disposition.match(/filename="([^"]*)"/i)?.[1];
    const mimeType = headerBlock.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim();

    if (name !== undefined) {
      if (filename !== undefined) {
        files.push({ name, filename, mimeType: mimeType ?? "application/octet-stream", data: partBody });
      } else {
        fields[name] = partBody.toString("utf8");
      }
    }

    cursor = nextDelimiter;
  }

  return { fields, files };
}
