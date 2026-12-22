import type { ImageCombineOptions } from "@sentix-ai/protocol";

/**
 * Merges several pictures into ONE image file in the browser, for an `attachment_request` that
 * carries `combine` (for example "send the front and back of your card as one picture"). Zero
 * dependencies: only `<canvas>` and `toBlob`, the same primitives `attachment-optimize.ts` uses.
 *
 * Why this exists: a server flow often wants one file per step, and a user holding up two photos
 * should not have to stitch them together first. Doing it here also keeps the upload small (one
 * re-encoded file instead of several originals).
 *
 * The module is split in three so each part is testable without a browser:
 *  - `computeCombineLayout`: pure geometry (sizes in, positions out);
 *  - `combineImages`: orchestration (decode, draw, encode, retry at lower quality), with every
 *    browser call behind `CombineDeps`;
 *  - `browserCombineDeps`: the real `createImageBitmap` / `<canvas>` implementation.
 */

/** Longest side of the merged canvas in pixels. Bigger pictures are scaled down together so a
 *  phone photo set can never ask the browser for an enormous canvas (which fails silently on
 *  some devices). */
export const MAX_COMBINED_SIDE = 4096;
/** Default gap between pictures, in pixels. */
const DEFAULT_GAP = 8;
/** Encoder qualities tried in order until the result fits the size limit. */
const QUALITY_LADDER = [0.85, 0.7, 0.55, 0.4];

/** Size of one decoded picture. */
export interface ImageSize {
  width: number;
  height: number;
}

/** Where one picture goes on the merged canvas. */
export interface PlacedImage {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A thin separator line between two pictures. */
export interface DividerLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** The full plan for the merged canvas. */
export interface CombineLayout {
  width: number;
  height: number;
  items: PlacedImage[];
  dividers: DividerLine[];
}

/**
 * Works out where each picture goes. Pictures are scaled to a common width (stacked, the
 * default) or a common height (side by side) so the result has no ragged edge, keeping each
 * picture's aspect ratio. If the whole thing would exceed `MAX_COMBINED_SIDE`, everything is
 * scaled down by the same factor.
 *
 * @param sizes Natural size of each picture, in order.
 * @param options The request's combine options (`direction`, `gap`).
 * @returns Canvas size, a rectangle per picture and a divider line per gap.
 */
export function computeCombineLayout(sizes: ImageSize[], options: Pick<ImageCombineOptions, "direction" | "gap">): CombineLayout {
  const horizontal = options.direction === "horizontal";
  const gap = Math.max(0, Math.round(options.gap ?? DEFAULT_GAP));
  if (sizes.length === 0) return { width: 0, height: 0, items: [], dividers: [] };

  // Common size of the shared axis: the largest picture's, so nothing is blown up past what the
  // biggest source already had.
  const shared = horizontal ? Math.max(...sizes.map((s) => s.height)) : Math.max(...sizes.map((s) => s.width));

  // Each picture scaled so its shared-axis size equals `shared`.
  let scaled = sizes.map((s) =>
    horizontal
      ? { width: (s.width * shared) / s.height, height: shared }
      : { width: shared, height: (s.height * shared) / s.width },
  );

  const totalAlong = (list: ImageSize[]): number =>
    list.reduce((sum, s) => sum + (horizontal ? s.width : s.height), 0) + gap * (sizes.length - 1);
  const totalAcross = shared;

  // One uniform factor keeps every picture in proportion while fitting the canvas limit.
  const factor = Math.min(1, MAX_COMBINED_SIDE / Math.max(totalAlong(scaled), totalAcross));
  if (factor < 1) scaled = scaled.map((s) => ({ width: s.width * factor, height: s.height * factor }));

  const scaledGap = Math.round(gap * factor);
  const items: PlacedImage[] = [];
  const dividers: DividerLine[] = [];
  let cursor = 0;
  const across = Math.round(totalAcross * factor);

  scaled.forEach((s, index) => {
    const width = Math.round(s.width);
    const height = Math.round(s.height);
    items.push(horizontal ? { x: cursor, y: 0, width, height } : { x: 0, y: cursor, width, height });
    cursor += horizontal ? width : height;
    if (index < scaled.length - 1) {
      // The divider sits in the middle of the gap (or on the seam when there is no gap).
      const mid = cursor + scaledGap / 2;
      dividers.push(horizontal ? { x1: mid, y1: 0, x2: mid, y2: across } : { x1: 0, y1: mid, x2: across, y2: mid });
      cursor += scaledGap;
    }
  });

  return horizontal ? { width: cursor, height: across, items, dividers } : { width: across, height: cursor, items, dividers };
}

/** A decoded picture, as the drawing code needs it. `source` is whatever the canvas can draw. */
export interface DecodedImage extends ImageSize {
  source: unknown;
  close?: () => void;
}

/** The slice of the 2D canvas context the merge uses (a real `CanvasRenderingContext2D` fits). */
export interface DrawContext {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  font: string;
  textBaseline: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  drawImage(source: unknown, x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
}

/** The slice of a canvas the merge uses. */
export interface DrawCanvas {
  getContext(kind: "2d"): DrawContext | null;
}

/** Every browser capability `combineImages` needs, so tests can supply fakes. */
export interface CombineDeps {
  decode(file: File): Promise<DecodedImage>;
  createCanvas(width: number, height: number): DrawCanvas;
  /** Encodes the canvas. Resolves `null` when the browser cannot produce that type (browsers
   *  silently return PNG for an unsupported type; the real implementation turns that into null). */
  encode(canvas: DrawCanvas, mimeType: "image/webp" | "image/jpeg", quality: number): Promise<Blob | null>;
}

/** Why a merge did not produce a file. The widget turns each into a clear message. */
export type CombineFailure = "empty" | "too_many" | "non_image" | "decode_failed" | "encode_failed" | "too_large";

export type CombineResult = { ok: true; file: File } | { ok: false; reason: CombineFailure };

/**
 * Merges `files` into one image.
 *
 * Output format is the requested one (default WebP), deliberately bypassing the widget's usual
 * AVIF-first preference: the consumer asked for a specific format. When the browser cannot
 * encode WebP it falls back to JPEG rather than failing. If the encoded file is larger than
 * `maxBytes`, it retries at lower quality before giving up with `"too_large"`.
 *
 * @param files The picked pictures, in the order they should appear.
 * @param options The request's `combine` options.
 * @param maxBytes Size limit for the merged file (from the request's `maxSizeMB`), if any.
 * @param deps Browser capabilities; defaults to the real ones.
 * @returns The merged file, or the reason it could not be produced.
 */
export async function combineImages(
  files: File[],
  options: ImageCombineOptions,
  maxBytes?: number,
  deps: CombineDeps = browserCombineDeps,
): Promise<CombineResult> {
  if (files.length === 0) return { ok: false, reason: "empty" };
  if (files.length > options.maxFiles) return { ok: false, reason: "too_many" };
  // SVG is excluded: it has no fixed pixel size, and decoding untrusted SVG into a canvas is not
  // worth the risk for a feature meant for photos.
  if (files.some((file) => !file.type.startsWith("image/") || file.type === "image/svg+xml")) {
    return { ok: false, reason: "non_image" };
  }

  let decoded: DecodedImage[];
  try {
    decoded = await Promise.all(files.map((file) => deps.decode(file)));
  } catch {
    return { ok: false, reason: "decode_failed" };
  }

  try {
    const layout = computeCombineLayout(decoded, options);
    const canvas = deps.createCanvas(layout.width, layout.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return { ok: false, reason: "encode_failed" };

    // White background so transparent pictures and any rounding gaps do not turn black in JPEG.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, layout.width, layout.height);
    layout.items.forEach((place, index) => ctx.drawImage(decoded[index].source, place.x, place.y, place.width, place.height));

    // Thin divider lines between pictures.
    ctx.strokeStyle = "#c8c8c8";
    ctx.lineWidth = 1;
    for (const line of layout.dividers) {
      ctx.beginPath();
      ctx.moveTo(line.x1, line.y1);
      ctx.lineTo(line.x2, line.y2);
      ctx.stroke();
    }

    if (options.numbered) {
      layout.items.forEach((place, index) => {
        const size = Math.max(14, Math.round(Math.min(place.width, place.height) * 0.05));
        ctx.font = `bold ${size}px sans-serif`;
        ctx.textBaseline = "top";
        // A light outline-by-offset keeps the number readable on both dark and bright pictures.
        ctx.fillStyle = "#ffffff";
        ctx.fillText(`${index + 1}.`, place.x + size / 2 + 1, place.y + size / 2 + 1);
        ctx.fillStyle = "#000000";
        ctx.fillText(`${index + 1}.`, place.x + size / 2, place.y + size / 2);
      });
    }

    const requested = options.format === "jpeg" ? "image/jpeg" : "image/webp";
    const startQuality = clampQuality(options.quality ?? QUALITY_LADDER[0]);
    const qualities = [startQuality, ...QUALITY_LADDER.filter((q) => q < startQuality)];

    let produced = false;
    for (const quality of qualities) {
      let blob = await deps.encode(canvas, requested, quality);
      if (!blob && requested === "image/webp") blob = await deps.encode(canvas, "image/jpeg", quality);
      if (!blob) return { ok: false, reason: "encode_failed" };
      produced = true;
      if (maxBytes === undefined || blob.size <= maxBytes) {
        const extension = blob.type === "image/jpeg" ? "jpg" : "webp";
        return { ok: true, file: new File([blob], `combined.${extension}`, { type: blob.type }) };
      }
    }
    return { ok: false, reason: produced ? "too_large" : "encode_failed" };
  } catch {
    return { ok: false, reason: "encode_failed" };
  } finally {
    for (const image of decoded) image.close?.();
  }
}

/**
 * The message shown to the user for a failed merge. `combineNonImage` and `combineTooLarge` can
 * be overridden through `i18n.strings`; the other reasons have fixed generic wording.
 *
 * @param reason What went wrong.
 * @param strings The widget's `i18n.strings`.
 * @param limitMB The size limit, used in the default "too large" wording when known.
 */
export function describeCombineFailure(reason: CombineFailure, strings?: Record<string, string>, limitMB?: number): string {
  switch (reason) {
    case "non_image":
      return strings?.combineNonImage ?? "Only pictures can be combined. Please choose image files.";
    case "too_large":
      return (
        strings?.combineTooLarge ??
        `The combined picture is too large${limitMB ? ` (limit ${limitMB} MB)` : ""}. Try fewer or smaller pictures.`
      );
    case "too_many":
      return "Too many pictures were chosen.";
    case "empty":
      return "Please choose at least one picture.";
    case "decode_failed":
      return "One of the pictures could not be read. Please choose a different one.";
    case "encode_failed":
      return "The pictures could not be combined in this browser. Please try again.";
  }
}

function clampQuality(quality: number): number {
  if (!Number.isFinite(quality)) return QUALITY_LADDER[0];
  return Math.min(1, Math.max(0.1, quality));
}

/** The real browser implementation of `CombineDeps`. */
export const browserCombineDeps: CombineDeps = {
  async decode(file) {
    const bitmap = await createImageBitmap(file);
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
  },
  createCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return {
      getContext: () => canvas.getContext("2d") as unknown as DrawContext | null,
      // Kept on the object so `encode` can reach the real element again.
      element: canvas,
    } as DrawCanvas & { element: HTMLCanvasElement };
  },
  encode(canvas, mimeType, quality) {
    const element = (canvas as DrawCanvas & { element: HTMLCanvasElement }).element;
    return new Promise((resolve) => {
      // A browser that cannot encode the requested type answers with PNG instead of failing, so
      // comparing the blob's type is the only reliable support check.
      element.toBlob((blob) => resolve(blob && blob.type === mimeType ? blob : null), mimeType, quality);
    });
  },
};
