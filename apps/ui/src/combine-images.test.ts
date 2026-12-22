import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_COMBINED_SIDE,
  combineImages,
  computeCombineLayout,
  describeCombineFailure,
  type CombineDeps,
  type DecodedImage,
  type DrawCanvas,
  type DrawContext,
} from "./combine-images.js";

describe("computeCombineLayout", () => {
  it("stacks pictures at a common width, keeping aspect ratios, with the gap between them", () => {
    const layout = computeCombineLayout([{ width: 100, height: 50 }, { width: 200, height: 100 }], { gap: 10 });
    assert.equal(layout.width, 200);
    assert.deepEqual(layout.items, [
      { x: 0, y: 0, width: 200, height: 100 },
      { x: 0, y: 110, width: 200, height: 100 },
    ]);
    assert.equal(layout.height, 210);
    // The divider sits in the middle of the gap and spans the full width.
    assert.deepEqual(layout.dividers, [{ x1: 0, y1: 105, x2: 200, y2: 105 }]);
  });

  it("places pictures side by side at a common height when horizontal", () => {
    const layout = computeCombineLayout([{ width: 50, height: 100 }, { width: 100, height: 200 }], { direction: "horizontal", gap: 4 });
    assert.equal(layout.height, 200);
    assert.deepEqual(layout.items, [
      { x: 0, y: 0, width: 100, height: 200 },
      { x: 104, y: 0, width: 100, height: 200 },
    ]);
    assert.equal(layout.width, 204);
    assert.deepEqual(layout.dividers, [{ x1: 102, y1: 0, x2: 102, y2: 200 }]);
  });

  it("puts the divider on the seam when there is no gap", () => {
    const layout = computeCombineLayout([{ width: 100, height: 100 }, { width: 100, height: 100 }], { gap: 0 });
    assert.equal(layout.height, 200);
    assert.deepEqual(layout.dividers, [{ x1: 0, y1: 100, x2: 100, y2: 100 }]);
  });

  it("scales everything down together so no side exceeds the canvas limit", () => {
    const layout = computeCombineLayout(
      [{ width: 3000, height: 3000 }, { width: 3000, height: 3000 }, { width: 3000, height: 3000 }],
      { gap: 0 },
    );
    assert.ok(layout.height <= MAX_COMBINED_SIDE);
    assert.ok(layout.width <= MAX_COMBINED_SIDE);
    // Still three equal squares.
    assert.equal(new Set(layout.items.map((i) => i.width)).size, 1);
    assert.equal(layout.items[0].width, layout.items[0].height);
  });

  it("handles one picture and no pictures", () => {
    const single = computeCombineLayout([{ width: 80, height: 60 }], {});
    assert.deepEqual(single.items, [{ x: 0, y: 0, width: 80, height: 60 }]);
    assert.deepEqual(single.dividers, []);
    assert.deepEqual(computeCombineLayout([], {}), { width: 0, height: 0, items: [], dividers: [] });
  });
});

/** Records every canvas operation so tests can assert what was drawn. */
class FakeCanvas implements DrawCanvas {
  readonly ops: Array<{ op: string; args: unknown[] }> = [];
  readonly context: DrawContext;
  constructor(readonly width: number, readonly height: number) {
    const record = (op: string) => (...args: unknown[]) => void this.ops.push({ op, args });
    this.context = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 0,
      font: "",
      textBaseline: "",
      fillRect: record("fillRect"),
      drawImage: record("drawImage"),
      beginPath: record("beginPath"),
      moveTo: record("moveTo"),
      lineTo: record("lineTo"),
      stroke: record("stroke"),
      fillText: record("fillText"),
    };
  }
  getContext(): DrawContext {
    return this.context;
  }
}

function pngFile(name: string, type = "image/png"): File {
  return new File([new Uint8Array(10)], name, { type });
}

interface FakeDeps extends CombineDeps {
  canvases: FakeCanvas[];
  encodeCalls: Array<{ mimeType: string; quality: number }>;
  closed: string[];
}

/**
 * `sizes` maps a file name to its decoded size. `sizeAt` decides how many bytes the encoder
 * produces for a quality, so the retry-at-lower-quality path can be driven precisely.
 * `supported` lists the encoder types this fake browser can produce.
 */
function fakeDeps(options: {
  sizes?: Record<string, { width: number; height: number }>;
  sizeAt?: (quality: number) => number;
  supported?: string[];
  failDecode?: boolean;
}): FakeDeps {
  const supported = options.supported ?? ["image/webp", "image/jpeg"];
  const deps: FakeDeps = {
    canvases: [],
    encodeCalls: [],
    closed: [],
    async decode(file: File): Promise<DecodedImage> {
      if (options.failDecode) throw new Error("cannot decode");
      const size = options.sizes?.[file.name] ?? { width: 100, height: 100 };
      return { ...size, source: file.name, close: () => deps.closed.push(file.name) };
    },
    createCanvas(width: number, height: number): DrawCanvas {
      const canvas = new FakeCanvas(width, height);
      deps.canvases.push(canvas);
      return canvas;
    },
    async encode(_canvas, mimeType, quality) {
      deps.encodeCalls.push({ mimeType, quality });
      if (!supported.includes(mimeType)) return null;
      return new Blob([new Uint8Array(options.sizeAt ? options.sizeAt(quality) : 100)], { type: mimeType });
    },
  };
  return deps;
}

const baseOptions = { maxFiles: 3 };

describe("combineImages", () => {
  it("draws every picture at its layout position on a white background, with dividers", async () => {
    const deps = fakeDeps({ sizes: { "a.png": { width: 100, height: 50 }, "b.png": { width: 100, height: 50 } } });
    const result = await combineImages([pngFile("a.png"), pngFile("b.png")], { ...baseOptions, gap: 10 }, undefined, deps);
    assert.equal(result.ok, true);

    const [canvas] = deps.canvases;
    assert.equal(canvas.width, 100);
    assert.equal(canvas.height, 110);
    assert.deepEqual(canvas.ops[0], { op: "fillRect", args: [0, 0, 100, 110] });
    const draws = canvas.ops.filter((o) => o.op === "drawImage");
    assert.deepEqual(draws.map((d) => d.args), [
      ["a.png", 0, 0, 100, 50],
      ["b.png", 0, 60, 100, 50],
    ]);
    assert.equal(canvas.ops.filter((o) => o.op === "stroke").length, 1);
    // Every decoded bitmap is released.
    assert.deepEqual(deps.closed.sort(), ["a.png", "b.png"]);
  });

  it("writes 1., 2. labels only when numbered is set", async () => {
    const plain = fakeDeps({});
    await combineImages([pngFile("a.png"), pngFile("b.png")], baseOptions, undefined, plain);
    assert.equal(plain.canvases[0].ops.filter((o) => o.op === "fillText").length, 0);

    const numbered = fakeDeps({});
    await combineImages([pngFile("a.png"), pngFile("b.png")], { ...baseOptions, numbered: true }, undefined, numbered);
    const labels = numbered.canvases[0].ops.filter((o) => o.op === "fillText").map((o) => o.args[0]);
    assert.deepEqual([...new Set(labels)], ["1.", "2."]);
  });

  it("outputs WebP by default and never asks for AVIF, which the widget otherwise prefers", async () => {
    const deps = fakeDeps({});
    const result = await combineImages([pngFile("a.png")], baseOptions, undefined, deps);
    assert.equal(result.ok && result.file.type, "image/webp");
    assert.equal(result.ok && result.file.name, "combined.webp");
    assert.ok(deps.encodeCalls.every((call) => call.mimeType !== ("image/avif" as string)));
  });

  it("honours a requested jpeg format and quality", async () => {
    const deps = fakeDeps({});
    const result = await combineImages([pngFile("a.png")], { ...baseOptions, format: "jpeg", quality: 0.6 }, undefined, deps);
    assert.equal(result.ok && result.file.type, "image/jpeg");
    assert.deepEqual(deps.encodeCalls[0], { mimeType: "image/jpeg", quality: 0.6 });
  });

  it("falls back to JPEG when the browser cannot encode WebP", async () => {
    const deps = fakeDeps({ supported: ["image/jpeg"] });
    const result = await combineImages([pngFile("a.png")], baseOptions, undefined, deps);
    assert.equal(result.ok && result.file.type, "image/jpeg");
    assert.equal(result.ok && result.file.name, "combined.jpg");
  });

  it("retries at a lower quality when the result is over the size limit", async () => {
    // 1000 bytes at quality 1.0, scaling with quality; limit 600 only fits at 0.55 or lower.
    const deps = fakeDeps({ sizeAt: (quality) => Math.round(quality * 1000) });
    const result = await combineImages([pngFile("a.png")], baseOptions, 600, deps);
    assert.equal(result.ok, true);
    assert.deepEqual(deps.encodeCalls.map((c) => c.quality), [0.85, 0.7, 0.55]);
    assert.ok(result.ok && result.file.size <= 600);
  });

  it("fails with too_large when no quality fits the limit", async () => {
    const deps = fakeDeps({ sizeAt: () => 5000 });
    const result = await combineImages([pngFile("a.png")], baseOptions, 100, deps);
    assert.deepEqual(result, { ok: false, reason: "too_large" });
  });

  it("refuses a non-image file, an SVG, too many files, no files, and an undecodable picture", async () => {
    const deps = fakeDeps({});
    assert.deepEqual(await combineImages([pngFile("a.pdf", "application/pdf")], baseOptions, undefined, deps), { ok: false, reason: "non_image" });
    assert.deepEqual(await combineImages([pngFile("a.svg", "image/svg+xml")], baseOptions, undefined, deps), { ok: false, reason: "non_image" });
    assert.deepEqual(
      await combineImages([pngFile("1.png"), pngFile("2.png"), pngFile("3.png"), pngFile("4.png")], baseOptions, undefined, deps),
      { ok: false, reason: "too_many" },
    );
    assert.deepEqual(await combineImages([], baseOptions, undefined, deps), { ok: false, reason: "empty" });
    assert.deepEqual(await combineImages([pngFile("a.png")], baseOptions, undefined, fakeDeps({ failDecode: true })), { ok: false, reason: "decode_failed" });
    assert.equal(deps.canvases.length, 0, "nothing is drawn for a refused request");
  });
});

describe("describeCombineFailure", () => {
  it("uses the overridable i18n strings for the two user-facing refusals", () => {
    const strings = { combineNonImage: "Nur Bilder", combineTooLarge: "Zu gross" };
    assert.equal(describeCombineFailure("non_image", strings), "Nur Bilder");
    assert.equal(describeCombineFailure("too_large", strings), "Zu gross");
  });

  it("falls back to clear English wording, naming the size limit when known", () => {
    assert.match(describeCombineFailure("non_image"), /Only pictures/);
    assert.match(describeCombineFailure("too_large", undefined, 5), /limit 5 MB/);
    assert.match(describeCombineFailure("too_large"), /too large/);
  });

  it("has a message for every other reason", () => {
    for (const reason of ["empty", "too_many", "decode_failed", "encode_failed"] as const) {
      assert.ok(describeCombineFailure(reason).length > 0, reason);
    }
  });
});
