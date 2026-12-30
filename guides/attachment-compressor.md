# Plugging in your own attachment compressor

`apps/ui`'s widget compresses attachments client-side before they ever leave the browser — see
the design doc → "## Attachments" → "### Frontend optimization". By default this is
entirely dependency-free: images get re-encoded to AVIF/WebP via the browser's own `<canvas>`,
and text PDFs get structurally recompressed via a hand-rolled parser plus the Web Platform's
`CompressionStream`. Neither one needs a third-party library, and the widget's own bundle stays
small because of it.

Sometimes that's not enough — you want real image downscaling, a specific codec, or (the case
that actually needs a library) to turn a *scanned* PDF into something a lot smaller by rendering
its pages and re-encoding them. `features.attachments.attachmentCompressor` is the escape hatch
for exactly that: you supply the function, `apps/ui` never imports or bundles whatever it wraps.
The dependency lives in **your** app's bundle, not the widget's.

## The contract

```ts
attachmentCompressor?: {
  compress: (file: File, mimeType: string) => Promise<File>;
  override?: boolean;  // default true
  timeoutMs?: number;   // default 10000
};
```

`compress` is called once per attached file, for every file the user (or an agent-posed
`attachment_request`) attaches — not just images or PDFs. What happens with its result:

- **Return the exact same `File` instance you were given** to decline handling this particular
  file (e.g. your compressor only knows about images, and this attachment is a `.docx`). This is
  checked by reference equality, not by comparing bytes — `return file;`, not a copy of it. A
  declined file always falls through to the widget's own built-in optimizer for that type (or
  passes through completely untouched, for a type the built-in doesn't handle either).
- **Throw, or don't settle within `timeoutMs`** — treated exactly the same as declining. This is
  a best-effort size-saving pass, never a hard requirement for attaching a file, so any failure
  on your end just falls back to the built-in rather than blocking the user.
- **Return a genuinely different `File`** — what happens next depends on `override`:
  - `override: true` (the default) — your result is final. The built-in optimizer never touches
    it.
  - `override: false` — the built-in optimizer still runs *on top of* your result. Useful when
    your `compress` does something the built-ins can't (downscaling, page rendering) but you
    still want the built-in's structural cleanup afterward.

`timeoutMs` only bounds how long the widget *waits* for `compress` — there's no way to force-
cancel an arbitrary in-flight `Promise` in JavaScript, so a slow `compress` call keeps running in
the background even after the widget has already moved on to the fallback. Keep this in mind if
your library does something with side effects (e.g. posting metrics) on completion.

## Worked example: `browser-image-compression`

[`browser-image-compression`](https://www.npmjs.com/package/browser-image-compression) is one of
the most widely used client-side image compression libraries — it already takes a `File` and
returns a `Promise<File>`, so it's close to a drop-in match for this contract.

```bash
npm install browser-image-compression
```

```ts
import imageCompression from "browser-image-compression";
// The widget is loaded from the npm CDN (see README "Distribution"), which defines window.SentixAI.

const chatbot = new window.SentixAI({
  identity: { name: "Support" },
  connection: { apiUrl: "https://your-backend.example" },
  features: {
    attachments: {
      enabled: true,
      accept: "any",
      attachmentCompressor: {
        async compress(file, mimeType) {
          // Only handle images ourselves — decline everything else (PDFs, text, ...) so the
          // widget's own built-ins (or a plain pass-through) still apply to those.
          if (!mimeType.startsWith("image/")) return file;

          try {
            return await imageCompression(file, {
              maxSizeMB: 1,
              maxWidthOrHeight: 1600,
              useWebWorker: true,
            });
          } catch {
            // Match the widget's own fallback stance: a failed compression attempt should never
            // block the attachment — decline instead, so the built-in AVIF/WebP re-encode (or,
            // failing that, the original file) still goes out.
            return file;
          }
        },
        // override defaults to true — browser-image-compression's own result is used as-is,
        // the widget's built-in Canvas re-encode doesn't run a second pass on top of it.
      },
    },
  },
});
```

A few things worth calling out in this example:
- The early `return file` for non-image mime types is the decline signal — it's what lets PDFs
  keep going through the widget's own built-in structural recompression untouched by this
  compressor.
- The `catch` block also declines, for the same reason `optimizeImageFile` itself falls back to
  the original file on any failure — an attachment should never fail to send just because
  optimization didn't work out.
- `useWebWorker: true` keeps the compression off the main thread — worth doing for any
  CPU-heavy `compress` implementation, since this all runs while the user is actively composing
  a message.

## The bigger case: scanned PDFs via `pdf.js`

the design doc is explicit that the widget's built-in PDF recompression only handles
*text* PDFs — a scanned/image PDF's bulk is in raster page images, and shrinking those for real
means rendering each page and re-encoding it, which needs an actual PDF-rendering library
(`pdfjs-dist`, the standard one). That's deliberately out of the widget's own zero-dependency
scope — but it's exactly what `attachmentCompressor` exists to make possible without the widget
ever taking on that dependency itself:

```ts
attachmentCompressor: {
  async compress(file, mimeType) {
    if (mimeType !== "application/pdf") return file;
    if (file.size < 2 * 1024 * 1024) return file; // small PDFs aren't worth the cost — decline

    // Render each page via pdfjs-dist to a <canvas>, re-encode each as WebP, and rebuild a PDF
    // from the results (e.g. with pdf-lib) — real work, real dependencies, entirely your own.
    return await rebuildScannedPdfWithPdfJs(file);
  },
  override: false, // let the widget's built-in still strip unused objects / deflate streams afterward
},
```

`override: false` here is deliberate: your `compress` handles the part the built-in genuinely
can't (page rendering), and the built-in's own structural pass (stripping unused objects,
deflating streams) still gets a chance to shrink whatever your rebuild produced.

## A note on `timeoutMs`

The default is 10 seconds. If your `compress` implementation loads a WASM codec on first use
(a real cost for something like `pdfjs-dist`), consider raising this — a decline caused by a slow
cold start still produces a working attachment (the built-in runs instead), just not the
optimization you configured:

```ts
attachmentCompressor: {
  compress: myPdfCompressor,
  timeoutMs: 30_000,
},
```
