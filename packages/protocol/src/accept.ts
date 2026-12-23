import type { AttachmentAccept } from "./ui-schema.js";

/**
 * Turns an `attachment_request`'s `accept` into the list of MIME patterns it stands for: exact
 * types (`application/pdf`) and wildcards (`image/*`). `undefined` means "anything goes", so a
 * caller can skip the check entirely.
 *
 * Shared by the widget (its file picker's `accept` attribute) and the WhatsApp channel (which has
 * no picker and must check each incoming file itself), so both read the same shorthands the same
 * way.
 *
 * @param accept - The block's `accept` value: a shorthand or an explicit list of MIME types.
 * @returns The patterns, or `undefined` for `"any"`.
 */
export function acceptToMimePatterns(accept: AttachmentAccept): string[] | undefined {
  if (Array.isArray(accept)) return accept;
  switch (accept) {
    case "image":
      return ["image/*"];
    case "pdf":
      return ["application/pdf"];
    case "text":
      return ["text/*"];
    case "audio":
      return ["audio/*"];
    case "video":
      return ["video/*"];
    default:
      // "any", and a string the schema does not know: no restriction rather than a wrong one.
      return undefined;
  }
}

/**
 * Whether a file of `mimeType` is allowed by `accept`.
 *
 * Parameters on the MIME type (`audio/ogg; codecs=opus`, which is how WhatsApp reports a voice
 * note) are ignored, and the comparison is case-insensitive.
 *
 * @param accept - The block's `accept` value.
 * @param mimeType - The file's declared MIME type.
 * @returns True when the file is allowed.
 */
export function mimeMatchesAccept(accept: AttachmentAccept, mimeType: string): boolean {
  const patterns = acceptToMimePatterns(accept);
  if (patterns === undefined) return true;
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return patterns.some((pattern) => {
    const wanted = pattern.trim().toLowerCase();
    return wanted.endsWith("/*") ? type.startsWith(wanted.slice(0, -1)) : type === wanted;
  });
}

/**
 * Plain words for what `accept` allows, for a message to the visitor ("photos", "a PDF").
 *
 * @param accept - The block's `accept` value.
 * @returns A short phrase; an explicit MIME list is shown as written.
 */
export function describeAccept(accept: AttachmentAccept): string {
  if (Array.isArray(accept)) return accept.join(", ");
  switch (accept) {
    case "image":
      return "a photo or image";
    case "pdf":
      return "a PDF";
    case "text":
      return "a text file";
    case "audio":
      return "a voice note or audio file";
    case "video":
      return "a video";
    default:
      return "a file";
  }
}
