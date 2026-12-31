#!/usr/bin/env node
/**
 * Folds everything the publishable backend package needs but doesn't build itself into
 * `apps/api`, right before `npm pack`/`npm publish` — two unrelated seams that happen to run at
 * the same point in the packaging step, not one concern:
 *
 * 1. **The widget's CDN bundle** — see the design doc → "## Widget distribution &
 *    supply-chain integrity" and its "### Implementation" subsection. `sentix-ai`
 *    (`apps/api`) is the single package a customer ever `npm install`s or points a CDN
 *    `<script src>` at (the design doc → "# Usage") — but the widget (`apps/ui`) is a
 *    completely separate Turbo workspace, built by Vite into `apps/ui/dist/sentix.js`, an IIFE
 *    bundle with zero knowledge of `apps/api`. Copying that one file into `apps/api/dist/
 *    sentix.js` is what lets an npm-supported CDN (jsDelivr, unpkg) serve it straight out of the
 *    published package by path — nothing backend-specific needs to happen for
 *    `.../sentix-ai@<version>/dist/sentix.js` to resolve. This script also computes the
 *    Subresource Integrity hash the architecture doc commits to publishing alongside every
 *    release.
 * 2. **The compliance docs** (`docs/privacy-policy-guidance.md`, `docs/guardrails-options.md`,
 *    `docs/security-threat-model.md`) — the design doc → "## Compliance documentation"
 *    calls these "docs we ship alongside the package," so a security/legal reviewer evaluating
 *    `sentix-ai` finds them in `node_modules/sentix-ai/docs/` without needing repo
 *    access. Copied as-is, no transformation.
 *
 * 3. **The internal workspace packages** (`packages/protocol`, `packages/types`) — the project
 *    publishes as ONE npm package, `sentix-ai`, so these two are never published on their
 *    own (both are `"private": true`). `npm pack` does not bundle npm-workspace symlinks, so
 *    this script copies their built `dist/` into `apps/api/node_modules/@sentix-ai/<name>/` as
 *    *real directories*; `apps/api`'s `bundleDependencies` then makes npm put them inside the
 *    tarball, and Node resolves `@sentix-ai/types` / `@sentix-ai/protocol` to them at runtime. The
 *    copies exist only for the duration of the pack: `--cleanup` (run by the `postpack` script)
 *    deletes them again so the workspace symlinks at the repo root take over for development.
 *
 * Deliberately a plain Node script, not a Turbo task: these are single cross-cutting steps run
 * once after `apps/api`/`apps/ui` have already built, not per-workspace units of work Turbo would
 * gain anything by caching/parallelizing on its own.
 *
 * Usage: `node scripts/package-widget.mjs [--cleanup]` (from anywhere — paths below are resolved relative to
 * this file, not the caller's cwd). Run via the root `npm run package` script (which builds
 * everything first) or automatically via `apps/api`'s own `prepack` script.
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const widgetSource = join(repoRoot, "apps/ui/dist/sentix.js");
const apiDistDir = join(repoRoot, "apps/api/dist");
const widgetDest = join(apiDistDir, "sentix.js");
const sriDest = join(apiDistDir, "sentix.js.sri");
/** The same bytes under the name jsDelivr expects for a minified build. Vite has already minified
 *  `sentix.js`, so nothing is transformed. Shipping the file ourselves means jsDelivr serves it
 *  as published instead of generating its own `sentix.min.js` with whatever Terser version it
 *  runs that day, which would silently break a consumer's SRI hash (B11). */
const minDest = join(apiDistDir, "sentix.min.js");
const minSriDest = join(apiDistDir, "sentix.min.js.sri");
const docsSource = join(repoRoot, "docs");
const docsDest = join(repoRoot, "apps/api/docs");

/** The repo-root LICENSE is copied next to `apps/api/package.json` for the duration of a pack:
 *  npm only auto-includes a LICENSE file that sits inside the package folder itself. */
const licenseSource = join(repoRoot, "LICENSE");
const licenseDest = join(repoRoot, "apps/api/LICENSE");
/** The NOTICE file Apache-2.0 asks redistributors to keep; `files` in apps/api lists it. */
const noticeSource = join(repoRoot, "NOTICE");
const noticeDest = join(repoRoot, "apps/api/NOTICE");
/** Same for the README: it becomes the package's page on npmjs.com. */
const readmeSource = join(repoRoot, "README.md");
const readmeDest = join(repoRoot, "apps/api/README.md");

/** Workspace packages folded into `sentix-ai`'s tarball (step 3 in the header comment). */
const vendoredPackages = ["protocol", "types"];
/** Where the real-directory copies live while packing — a scope folder under apps/api. */
const vendorRoot = join(repoRoot, "apps/api/node_modules/@sentix-ai");

// `--cleanup` mode (the `postpack` hook): remove the temporary copies and nothing else, so the
// workspace symlinks resolve again. Safe to run when nothing was vendored (rmSync `force`).
if (process.argv.includes("--cleanup")) {
  rmSync(vendorRoot, { recursive: true, force: true });
  rmSync(licenseDest, { force: true });
  rmSync(readmeDest, { force: true });
  rmSync(noticeDest, { force: true });
  // Drop apps/api/node_modules itself only if that was the sole thing in it — never delete
  // anything a developer put there on purpose.
  const nodeModules = join(repoRoot, "apps/api/node_modules");
  if (existsSync(nodeModules) && readdirSync(nodeModules).length === 0) {
    rmSync(nodeModules, { recursive: true });
  }
  console.log("[package-widget] removed vendored @sentix-ai/* copies and the LICENSE/README/NOTICE copies from apps/api");
  process.exit(0);
}

/** Fails loudly with a one-line fix rather than silently publishing a package missing (or
 *  carrying a stale) `sentix.js` — a customer who npm-installs `sentix-ai` and gets a 404
 *  loading the widget from their CDN has no way to diagnose that from their side. */
function requireBuilt(path, hint) {
  if (!existsSync(path)) {
    console.error(`[package-widget] missing "${path}" — ${hint}`);
    process.exit(1);
  }
}

requireBuilt(widgetSource, 'run "npm run build" (repo root) or "npm run build -w apps/ui" first');
requireBuilt(apiDistDir, 'run "npm run build" (repo root) or "npm run build -w apps/api" first');

// Version guard. The widget compares its own build version with the one the backend reports and
// warns on a mismatch, so the two must be the same number in every release. The changesets `fixed`
// group already keeps the package.json versions equal; this makes sure the widget bundle really
// carries that version (a stale Turbo cache or a hand-edited file would otherwise slip through
// and make every consumer see a false warning, or none when there is a real one).
{
  const readVersion = (file) => JSON.parse(readFileSync(join(repoRoot, file), "utf8")).version;
  const apiVersion = readVersion("apps/api/package.json");
  const uiVersion = readVersion("apps/ui/package.json");
  if (apiVersion !== uiVersion) {
    console.error(`[package-widget] version mismatch: apps/api is ${apiVersion} but apps/ui is ${uiVersion}. They are released together (changesets "fixed" group) and must match.`);
    process.exit(1);
  }
  // The minifier may write the string with double quotes, single quotes or backticks.
  const quotedVersion = new RegExp("([\"'`])" + apiVersion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\1");
  if (!quotedVersion.test(readFileSync(widgetSource, "utf8"))) {
    console.error(`[package-widget] apps/ui/dist/sentix.js does not contain the version ${apiVersion}. It was built from a different version: run "npm run build" again (clear the Turbo cache with "npx turbo run build --force" if it persists).`);
    process.exit(1);
  }
}

copyFileSync(widgetSource, widgetDest);
copyFileSync(widgetSource, minDest);
cpSync(docsSource, docsDest, { recursive: true });
requireBuilt(licenseSource, "the repo-root LICENSE file is missing");
copyFileSync(licenseSource, licenseDest);
copyFileSync(readmeSource, readmeDest);
requireBuilt(noticeSource, "the repo-root NOTICE file is missing");
copyFileSync(noticeSource, noticeDest);

// Step 3: vendor the internal workspace packages. Start from a clean slate so a copy left over
// from an interrupted earlier pack can never be mistaken for the current build.
rmSync(vendorRoot, { recursive: true, force: true });
for (const pkg of vendoredPackages) {
  const source = join(repoRoot, "packages", pkg);
  requireBuilt(join(source, "dist"), `run "npm run build" (repo root) — packages/${pkg} is not built`);
  const target = join(vendorRoot, pkg);
  mkdirSync(target, { recursive: true });
  copyFileSync(join(source, "package.json"), join(target, "package.json"));
  // Tests are compiled next to the sources; they must not ride along inside the tarball.
  cpSync(join(source, "dist"), join(target, "dist"), {
    recursive: true,
    filter: (path) => !/\.test\.(js|d\.ts)(\.map)?$/.test(path),
  });
}

// sha384 matches the `integrity="sha384-..."` attribute browsers expect for SRI — see
// the design doc → "## Widget distribution & supply-chain integrity".
const digest = createHash("sha384").update(readFileSync(widgetDest)).digest("base64");
const sri = `sha384-${digest}`;
writeFileSync(sriDest, `${sri}\n`);
// Identical bytes, so identical hash; written separately so each file has a `.sri` beside it.
writeFileSync(minSriDest, `${sri}\n`);

const { name, version } = JSON.parse(readFileSync(join(repoRoot, "apps/api/package.json"), "utf8"));

console.log(`[package-widget] copied apps/ui/dist/sentix.js -> apps/api/dist/sentix.js`);
console.log(`[package-widget] copied it again as apps/api/dist/sentix.min.js (the file the CDN serves as-is)`);
console.log(`[package-widget] SRI hash written to apps/api/dist/sentix.js.sri and sentix.min.js.sri`);
console.log(`[package-widget] copied docs/ -> apps/api/docs/`);
console.log(`[package-widget] vendored ${vendoredPackages.map((p) => "@sentix-ai/" + p).join(", ")} into apps/api/node_modules`);
console.log("");
console.log("Recommended <script> tag for this release (version-pinned, SRI-verified — see");
console.log('the design doc → "## Widget distribution & supply-chain integrity"):');
console.log("");
console.log(
  `<script src="https://cdn.jsdelivr.net/npm/${name}@${version}/dist/sentix.min.js" ` +
    `integrity="${sri}" crossorigin="anonymous"></script>`,
);
