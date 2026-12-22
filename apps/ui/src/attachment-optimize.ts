/**
 * Client-side attachment optimization — see the design doc → "## Attachments" →
 * "### Frontend optimization". Runs before a file leaves the browser, for both the
 * agent-requested (`AttachmentCard`) and user-initiated (`Composer`) attachment pickers, so
 * neither one duplicates this logic. `optimizeAttachment` is the one entry point both pickers
 * should call — it resolves a customer's own `attachmentCompressor` (if configured) against
 * this module's built-ins; see `guides/attachment-compressor.md` for a worked example.
 */
import type { AttachmentsFeatureConfig } from "@sentix-ai/types";
import { recompressPdf } from "./pdf-recompress.js";

/** Quality setting for the AVIF/WebP re-encode — high, per architecture.md: "re-encoding alone
 *  (not aggressive downscaling) does most of the size reduction," dimensions only shrink if the
 *  file is still oversized after re-encoding, which this module doesn't attempt (no resize
 *  floor has been decided yet — re-encode-only is the safe subset to ship now). */
const REENCODE_QUALITY = 0.85;

/** `AttachmentsFeatureConfig.imageTransform`'s own defaults — a picked image already under both
 *  of these isn't worth the decode+re-encode cost, since re-encoding it wouldn't meaningfully
 *  shrink it further. */
const DEFAULT_IMAGE_MAX_SIZE_KB = 2048;
const DEFAULT_IMAGE_MAX_DIMENSIONS: [number, number] = [1920, 1920];

/** Below this, a text PDF is already small enough that attempting optimization isn't worth the
 *  cost — see architecture.md: "most everyday text PDFs get skipped." 300KB is a conservative
 *  cut given typical multi-page text PDFs run smaller than this. */
const PDF_SKIP_THRESHOLD_BYTES = 300 * 1024;

/**
 * Re-encodes an image `File` to AVIF, falling back to WebP, falling back to the original file
 * untouched if neither is supported by the current browser — exactly the fallback chain
 * architecture.md specifies. Zero third-party dependencies: `<canvas>` + `toBlob` only.
 *
 * Skips the re-encode entirely (before spending anything on it beyond the decode already needed
 * to know pixel dimensions) when the file is already under *both* `transformConfig.maxSizeKB`
 * and `maxDimensions` — re-encoding an already-small image wouldn't meaningfully shrink it
 * further, so there's nothing to gain from the cost of doing so. If either threshold is
 * exceeded, the re-encode still runs as before.
 *
 * Detection works by checking the *returned* blob's `type`: a browser that doesn't support
 * encoding to the requested MIME type silently produces a `image/png` blob instead of the
 * type actually asked for (per the `HTMLCanvasElement.toBlob` spec) rather than erroring, so
 * comparing `blob.type` to the requested type is the only reliable support check.
 *
 * @param file - The original image file, as picked by the user.
 * @param transformConfig - `AttachmentsFeatureConfig.imageTransform`.
 * @returns The re-encoded file (same base name, new extension) if a smaller/supported encoding
 *   was produced, otherwise `file` unchanged.
 */
export async function optimizeImageFile(file: File, transformConfig?: AttachmentsFeatureConfig["imageTransform"]): Promise<File> {
  if (!file.type.startsWith("image/")) return file;
  // SVGs are already text/vector — re-encoding to a raster format would only make them bigger
  // and lose scalability, so they're left untouched.
  if (file.type === "image/svg+xml") return file;

  const maxSizeBytes = (transformConfig?.maxSizeKB ?? DEFAULT_IMAGE_MAX_SIZE_KB) * 1024;
  const [maxWidth, maxHeight] = transformConfig?.maxDimensions ?? DEFAULT_IMAGE_MAX_DIMENSIONS;

  try {
    const bitmap = await createImageBitmap(file);
    if (file.size <= maxSizeBytes && bitmap.width <= maxWidth && bitmap.height <= maxHeight) {
      bitmap.close();
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    const avif = await encodeCanvas(canvas, "image/avif");
    const best = avif ?? (await encodeCanvas(canvas, "image/webp"));
    if (!best || best.size >= file.size) return file;

    const extension = best.type === "image/avif" ? "avif" : "webp";
    const newName = file.name.replace(/\.[^.]+$/, "") + `.${extension}`;
    return new File([best], newName, { type: best.type, lastModified: file.lastModified });
  } catch {
    // Any failure in the above (unsupported image format, decode error, canvas tainted, etc.)
    // — fall back to the original file rather than blocking the attachment entirely. Frontend
    // optimization is a size-saving nicety, never a hard requirement for attaching a file.
    return file;
  }
}

/**
 * Best-effort image pixel dimensions, decoded via the same `createImageBitmap` this module's
 * re-encode already uses — no separate library. Used only to populate
 * `AttachmentMetadata.original`'s `width`/`height` when an original is being retained; `undefined`
 * (never a throw) for a non-image file or any decode failure, since those fields are themselves
 * optional/best-effort on the wire.
 */
async function getImageDimensions(file: File): Promise<{ width: number; height: number } | undefined> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return dims;
  } catch {
    return undefined;
  }
}

/** Wraps `canvas.toBlob` in a Promise, and returns `null` (rather than a mistyped blob) when the
 *  browser silently substituted a different encoding than the one requested — see
 *  `optimizeImageFile`'s doc comment for why that's the only reliable support signal. */
function encodeCanvas(canvas: HTMLCanvasElement, type: "image/avif" | "image/webp"): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob && blob.type === type ? blob : null),
      type,
      REENCODE_QUALITY,
    );
  });
}

/**
 * The cheap size-heuristic decision described in architecture.md's PDF strategy: whether a text
 * PDF is even worth attempting to optimize. Separated from `optimizePdfFile` itself so the
 * threshold check (essentially free) never has to wait on the recompression pass (real work —
 * parsing, decompressing, recompressing) to find out the file was going to be skipped anyway.
 *
 * @param file - The PDF file being considered.
 * @param mode - `AttachmentsFeatureConfig.optimizePdfs`.
 * @returns `true` if optimization is worth attempting.
 */
export function shouldAttemptPdfOptimization(file: File, mode: "auto" | "always" | "never" = "auto"): boolean {
  if (mode === "never") return false;
  if (mode === "always") return true;
  return file.size > PDF_SKIP_THRESHOLD_BYTES;
}

/**
 * Structurally recompresses a PDF `File` — strips objects unreachable from `/Root`, recompresses
 * streams — via `pdf-recompress.ts`'s zero-dependency parser/rewriter. Only the "text PDF" half
 * of architecture.md's PDF strategy; scanned/image PDFs need real page rendering (a genuine
 * external dependency, out of scope here) and are unaffected by this pass — they simply won't
 * shrink much, since their bulk is in raster image streams (`/DCTDecode`, etc.) this module
 * deliberately leaves untouched rather than risk mangling with no image codec available.
 *
 * @param file - The original PDF file, as picked by the user (or downloaded for a tool-posed
 *   `attachment_request`).
 * @param mode - `AttachmentsFeatureConfig.optimizePdfs`; gates whether this is even attempted.
 * @returns The recompressed file (same name) if recompression produced a smaller, structurally
 *   sound result, otherwise `file` unchanged.
 */
export async function optimizePdfFile(file: File, mode: "auto" | "always" | "never" = "auto"): Promise<File> {
  if (file.type !== "application/pdf" || !shouldAttemptPdfOptimization(file, mode)) return file;

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const recompressed = await recompressPdf(bytes);
    if (!recompressed) return file;
    return new File([recompressed], file.name, { type: "application/pdf", lastModified: file.lastModified });
  } catch {
    // Same fallback stance as optimizeImageFile: any failure anywhere in this pass falls back to
    // the original file untouched — optimization is a size-saving nicety, never a hard
    // requirement for attaching a file.
    return file;
  }
}

/** How long `optimizeAttachment` waits for a customer's `attachmentCompressor.compress` before
 *  treating it as declined and falling back to the built-in optimizer — see that field's own
 *  doc comment on `AttachmentsFeatureConfig` (`packages/types/src/widget-config.ts`). */
const DEFAULT_COMPRESSOR_TIMEOUT_MS = 10_000;

/**
 * Runs this module's own built-in optimizer for whichever type `file` actually is — the whole
 * of what `optimizeAttachment` used to do before `attachmentCompressor` existed, and still what
 * runs whenever no customer compressor is configured, declines a given file, throws, or times
 * out. Any file type neither built-in handles (anything other than an image or a PDF) passes
 * through unchanged, same as always.
 */
async function runBuiltInOptimization(file: File, config?: AttachmentsFeatureConfig): Promise<File> {
  if (file.type.startsWith("image/")) {
    return config?.optimizeImages !== false ? optimizeImageFile(file, config?.imageTransform) : file;
  }
  if (file.type === "application/pdf") {
    return optimizePdfFile(file, config?.optimizePdfs ?? "auto");
  }
  return file;
}

/**
 * What `optimizeAttachment` hands back — the file to actually upload, plus (only when it
 * genuinely differs from what the user picked) the original itself. `widget.ts` retains
 * `original.file` in memory keyed by this attachment's freshly-minted id, so the agent can ask
 * for it back at full fidelity later (`RequestOriginalAttachmentBlock`, `@sentix-ai/protocol`) if
 * the optimized version turns out to have lost detail it needed — see
 * `AttachmentMetadata.original`'s own doc comment for the full picture. `width`/`height` are
 * best-effort (only ever populated for images, via `getImageDimensions`) — their absence isn't
 * itself a signal of anything.
 */
export interface OptimizedAttachment {
  file: File;
  original?: { file: File; width?: number; height?: number };
}

/**
 * The one entry point both attachment pickers (`Composer.tsx`, `MessageItem.tsx`'s
 * `AttachmentCard`) call — resolves `config.attachmentCompressor` (if configured) against this
 * module's own built-in optimizers, per the rules documented on `attachmentCompressor` itself:
 *
 * 1. No `attachmentCompressor` configured → the built-in optimizer only, exactly as before this
 *    escape hatch existed.
 * 2. Otherwise, `compress(file, file.type)` is raced against `timeoutMs`. A rejection or a
 *    timeout is treated identically to the next case — the built-in still runs, this is a
 *    best-effort pass, not a hard requirement.
 * 3. `compress` returning the *exact same* `File` instance (reference equality — the customer's
 *    "I'm not handling this one" signal) → the built-in optimizer runs, regardless of `override`.
 * 4. `compress` returning a genuinely different file, with `override` at its default `true` →
 *    that result is final, the built-in never runs on it.
 * 5. Same as 4 but `override: false` → the built-in still runs, on top of `compress`'s output —
 *    a chain rather than a replacement.
 *
 * Whichever path produces the final file, if it's not the exact same `File` instance as `file`
 * (reference equality — the same signal `attachmentCompressor.compress`'s own decline convention
 * uses, applied here to "did anything change at all"), the *original* `file` is attached to the
 * result so it can be retained — regardless of whether the built-in or a customer compressor was
 * what changed it. See this function's own note above on why that's deliberately not scoped to
 * "images the built-in transformed" only.
 *
 * @param file - The original file, as picked by the user (or downloaded for a tool-posed
 *   `attachment_request`).
 * @param config - `features.attachments`; `undefined` behaves as if nothing were configured —
 *   built-ins only, each at its own default.
 */
export async function optimizeAttachment(file: File, config?: AttachmentsFeatureConfig): Promise<OptimizedAttachment> {
  const result = await resolveOptimizedFile(file, config);
  if (result === file) return { file };
  const dims = await getImageDimensions(file);
  return { file: result, original: { file, width: dims?.width, height: dims?.height } };
}

async function resolveOptimizedFile(file: File, config?: AttachmentsFeatureConfig): Promise<File> {
  const customCompressor = config?.attachmentCompressor;
  if (!customCompressor) return runBuiltInOptimization(file, config);

  const customized = await raceWithTimeout(
    customCompressor.compress(file, file.type),
    customCompressor.timeoutMs ?? DEFAULT_COMPRESSOR_TIMEOUT_MS,
  ).catch(() => file); // a thrown/rejected compress() and a timeout both fall back exactly like a decline

  // Reference equality, deliberately not a size/content comparison — see attachmentCompressor's
  // own doc comment for why this is the documented "decline" signal, not a heuristic.
  if (customized === file) return runBuiltInOptimization(file, config);

  return (customCompressor.override ?? true) ? customized : runBuiltInOptimization(customized, config);
}

/** Races `promise` against a `timeoutMs` timer, rejecting if it hasn't settled in time. This
 *  only bounds how long `optimizeAttachment` *waits* — it can't force-cancel `promise` itself
 *  (no such mechanism exists for an arbitrary `Promise`), so a slow `compress` call keeps
 *  running in the background even after this has already moved on to the fallback. */
function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`attachmentCompressor.compress did not settle within ${timeoutMs}ms`)), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}
