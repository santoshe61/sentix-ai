import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

/** The widget's own version. Read from THIS workspace's package.json (not apps/api's) so that a
 *  version bump changes a file Turbo already hashes for this build; reading another workspace's
 *  file could let a cached build keep a stale version. The changesets `fixed` group keeps both
 *  versions equal, and `scripts/package-widget.mjs` fails the pack if they ever differ. */
const widgetVersion = (JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string }).version;

/**
 * No @preact/preset-vite plugin — that would be a third-party dependency purely for JSX
 * convenience, and CLAUDE.md's "almost no external dependencies" rule only pre-approves Preact
 * itself, not its plugin ecosystem. Vite already bundles esbuild, and esbuild can lower classic
 * JSX (`h(...)`/`Fragment`) on its own — pointing it at Preact's `h`/`Fragment` here gets the
 * same JSX authoring experience with zero added packages. `tsconfig.json` sets the matching
 * `jsx`/`jsxFactory`/`jsxFragmentFactory` triad so the editor and `tsc -b` agree with this.
 *
 * No `jsxInject` — every `.tsx` file imports `{ h }` (and `Fragment` where used) from "preact"
 * itself. `tsc -b` needs that explicit import to resolve the classic-JSX-pragma identifiers and
 * to pull in Preact's `JSX.IntrinsicElements` augmentation (`jsxInject` is an esbuild-only,
 * build-time trick `tsc` never sees), so the import has to be real source — `jsxInject` would
 * then double-declare it and fail the build.
 */
export default defineConfig({
  // Replaced with the version string at build time; read by `src/version-check.ts`.
  define: { __SENTIX_VERSION__: JSON.stringify(widgetVersion) },
  esbuild: {
    jsxFactory: "h",
    jsxFragment: "Fragment",
  },
  build: {
    // The widget is a single self-contained UI bundle distributed over a CDN (see
    // the design doc → "## Widget distribution & supply-chain integrity") — one entry,
    // library-mode output, never split into lazy chunks that a customer's CDN/SRI setup would
    // have to account for individually.
    lib: {
      entry: "src/index.ts",
      name: "SentixAI",
      fileName: () => "sentix.js",
      formats: ["iife"],
    },
  },
});
