import type { AttachmentMetadata } from "@sentix-ai/protocol";
import type { AttachmentInput, GuardrailsConfig } from "@sentix-ai/types";

/**
 * Verifies incoming attachments before they ever reach the Agent Runtime — two independent
 * checks, per `GuardrailsConfig.attachmentSecurity`'s own doc comment:
 *
 * 1. **`verifyIntegrity`** (on by default, zero-dependency): does the file actually received
 *    match what the widget *claimed* about it — declared `AttachmentMetadata.size` vs. the
 *    actual received byte length, declared `mimeType` vs. the file's real magic-byte signature,
 *    and (when the widget reported `original` metadata) the received file's actual pixel
 *    dimensions being consistent with what was claimed as the original's. Never trusts
 *    client-declared metadata as fact — same trust boundary `AttachmentMetadata.mimeType`'s own
 *    doc comment already draws for `processAttachment`, applied here as an actual enforcement
 *    point rather than left to each customer's own handler to remember.
 * 2. **`scanAttachment`** (a customer-supplied hook, absent by default): real malware/virus
 *    scanning — deliberately not something this module builds itself (a real scanner is a
 *    genuine external dependency, out of scope for a "almost no external dependencies" package).
 *
 * A failure in either one rejects the *whole* turn, not just the one bad attachment — simpler
 * than trying to continue with a partial attachment set, and matches "tell the user to
 * re-upload" being about the turn they just sent, not a silent partial acceptance.
 */
export interface AttachmentVerificationResult {
  ok: boolean;
  /** Present only when `ok` is `false` — becomes the rejected turn's `ChatError.message`. */
  reason?: string;
}

/**
 * Runs both checks for every attachment `request.attachments` lists, short-circuiting on the
 * first failure. `attachmentFiles` is this turn's id → actual-bytes map
 * (`apps/api/src/hosting/mounted-adapter.ts`'s multipart parse) — an `AttachmentMetadata` entry
 * with no matching entry in this map is itself a failure (the widget claimed an attachment that
 * was never actually delivered), not silently skipped.
 */
export async function verifyAttachments(
  metadataList: AttachmentMetadata[],
  attachmentFiles: Map<string, AttachmentInput>,
  config: GuardrailsConfig["attachmentSecurity"] | undefined,
): Promise<AttachmentVerificationResult> {
  for (const metadata of metadataList) {
    const input = attachmentFiles.get(metadata.id);
    if (!input) {
      return { ok: false, reason: `Attachment "${metadata.id}" was declared but no matching file was received.` };
    }

    if (config?.verifyIntegrity !== false) {
      const integrity = checkIntegrity(metadata, input);
      if (!integrity.ok) return integrity;
    }

    if (config?.scanAttachment) {
      try {
        const scan = await config.scanAttachment(input);
        if (!scan.clean) {
          return { ok: false, reason: scan.reason ?? `Attachment "${metadata.filename}" was flagged by the configured attachment scanner.` };
        }
      } catch {
        // Fails open on a scanner error, deliberately — same "availability over blocking on a
        // flaky dependency" bias moderation.ts already takes for its own classifier: a broken or
        // temporarily-unreachable customer scanner shouldn't take down every attachment upload.
        // A security-conscious customer wanting the opposite (fail closed on scanner errors)
        // should have their own scanAttachment implementation treat its own failures as
        // { clean: false } rather than throwing.
      }
    }
  }

  return { ok: true };
}

/** Declared vs. actual size, declared vs. real magic-byte signature, and — when the widget
 *  reported an `original` — a sanity check that the received (optimized) file's own actual
 *  dimensions don't exceed what was claimed for the original (optimization only ever shrinks or
 *  preserves dimensions, never grows them). */
function checkIntegrity(metadata: AttachmentMetadata, input: AttachmentInput): AttachmentVerificationResult {
  if (input.size !== metadata.size) {
    return {
      ok: false,
      reason: `Attachment "${metadata.filename}" was corrupted or tampered with: declared size (${metadata.size} bytes) does not match the received file (${input.size} bytes). Please re-upload.`,
    };
  }

  const checker = SIGNATURE_CHECKS[metadata.mimeType];
  if (checker && !checker(input.data)) {
    return {
      ok: false,
      reason: `Attachment "${metadata.filename}" was corrupted or tampered with: declared type "${metadata.mimeType}" does not match the file's actual content. Please re-upload.`,
    };
  }

  if (metadata.original?.width !== undefined && metadata.original.height !== undefined) {
    const dims = extractImageDimensions(metadata.mimeType, input.data);
    if (dims && (dims.width > metadata.original.width || dims.height > metadata.original.height)) {
      return {
        ok: false,
        reason: `Attachment "${metadata.filename}" was corrupted or tampered with: its actual dimensions (${dims.width}x${dims.height}) exceed what was declared for its original (${metadata.original.width}x${metadata.original.height}). Please re-upload.`,
      };
    }
  }

  return { ok: true };
}

type SignatureCheck = (bytes: Uint8Array) => boolean;

/** Checks a fixed byte sequence at a given offset without allocating/spreading — safe for a
 *  large `bytes` array, since it only ever reads the handful of leading bytes it needs. */
function bytesEqual(bytes: Uint8Array, offset: number, expected: number[]): boolean {
  if (bytes.length < offset + expected.length) return false;
  return expected.every((value, i) => bytes[offset + i] === value);
}

function asciiEqual(bytes: Uint8Array, offset: number, text: string): boolean {
  return bytesEqual(bytes, offset, Array.from(text, (c) => c.charCodeAt(0)));
}

/**
 * Magic-byte signatures for the handful of attachment types this framework's own optimization
 * pipeline actually produces/expects (the design doc → "## Attachments") — deliberately
 * not an exhaustive file-type sniffer. A `mimeType` not in this map isn't signature-checked at
 * all (only its declared size, above) — not a gap so much as a defined boundary: extending this
 * to every conceivable type is a customer's own `scanAttachment` hook's job, not this module's.
 */
const SIGNATURE_CHECKS: Record<string, SignatureCheck> = {
  "image/jpeg": (b) => bytesEqual(b, 0, [0xff, 0xd8, 0xff]),
  "image/png": (b) => bytesEqual(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/gif": (b) => asciiEqual(b, 0, "GIF87a") || asciiEqual(b, 0, "GIF89a"),
  "image/webp": (b) => asciiEqual(b, 0, "RIFF") && asciiEqual(b, 8, "WEBP"),
  "application/pdf": (b) => asciiEqual(b, 0, "%PDF-"),
};

/**
 * Best-effort pixel-dimension extraction from a file's header bytes — no image-decode library,
 * just parsing the two most common photo/screenshot formats' well-documented header structure
 * (same "hand-rolled structural parser" pattern as `apps/ui/src/pdf-recompress.ts`). Returns
 * `undefined` for any other format, or on any parse surprise — this is a defense-in-depth sanity
 * check, not a hard requirement, so "can't tell" is always a safe, silent no-op, never a thrown
 * error.
 */
function extractImageDimensions(mimeType: string, bytes: Uint8Array): { width: number; height: number } | undefined {
  try {
    if (mimeType === "image/png") return extractPngDimensions(bytes);
    if (mimeType === "image/jpeg") return extractJpegDimensions(bytes);
    return undefined;
  } catch {
    return undefined;
  }
}

/** PNG: an 8-byte signature, then the IHDR chunk is always first — 4-byte length, "IHDR", then
 *  4-byte width and 4-byte height, both big-endian. Fixed offsets, no scanning needed. */
function extractPngDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24 || !bytesEqual(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) || !asciiEqual(bytes, 12, "IHDR")) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) };
}

/** JPEG: walk the marker segments after the SOI (FFD8) looking for a Start-Of-Frame marker
 *  (0xC0-0xCF, excluding 0xC4/0xC8/0xCC which aren't frame markers) — that segment's payload
 *  starts with 1 byte of precision, then 2-byte height and 2-byte width, both big-endian.
 *  Standalone markers (0xD0-0xD8, 0x01) carry no length field and are skipped without one;
 *  every other segment is skipped by its own declared length. Bails (returns `undefined`)
 *  rather than throwing on any structure this walk doesn't expect. */
function extractJpegDimensions(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (!bytesEqual(bytes, 0, [0xff, 0xd8, 0xff])) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2;

  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) return undefined; // every segment starts with an 0xFF marker prefix
    const marker = bytes[pos + 1];
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2;
      continue;
    }
    if (pos + 3 >= bytes.length) return undefined;
    const length = view.getUint16(pos + 2, false);
    const isFrameMarker = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrameMarker) {
      if (pos + 8 >= bytes.length) return undefined;
      return { height: view.getUint16(pos + 5, false), width: view.getUint16(pos + 7, false) };
    }
    pos += 2 + length;
  }
  return undefined;
}
