#!/usr/bin/env node
/**
 * Release gate: proves the `sentix-ai` tarball a customer would get from `npm install` is
 * complete and self-contained, *before* anything is published.
 *
 * What it does, in order:
 *   1. `npm pack` `apps/api` into a temp directory (this runs the real `prepack`/`postpack`
 *      hooks, so the widget bundle, docs, LICENSE and vendored `@sentix-ai/*` packages are all
 *      exercised exactly as `npm publish` would exercise them).
 *   2. Lists the tarball and asserts: required files present, no compiled tests / dev fixtures,
 *      and both bundled workspace packages inside.
 *   3. Installs the tarball into an empty consumer project and imports every public entry point
 *      (`.`, `./guided`, `./types`, `./protocol`) the way a customer's code would: first the
 *      guided/types/protocol entries with no `ai`/`zod` present, then `.` after installing them.
 *   4. Type-checks a small TypeScript file against those entry points under both modern
 *      (`NodeNext`, with the repo's TypeScript) and legacy (`node10`, with TypeScript 5.9, the last
 *      version that still has it) module resolution, so a missing or mis-mapped `.d.ts`
 *      (e.g. the bundled `@sentix-ai/*` declarations) fails here, not in a customer's editor.
 *
 * Why a script and not just `npm pack --dry-run`: a dry run cannot catch a broken install — the
 * failure this guards against is "published fine, `Cannot find package '@sentix-ai/types'` on the
 * customer's machine".
 *
 * Needs network access (step 3 installs the tarball and then `ai` and `zod` from the registry). Zero dependencies.
 * Usage: `node scripts/verify-package.mjs` (or `npm run release:verify` from the repo root,
 * which builds first).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const apiDir = join(repoRoot, "apps/api");
const workDir = mkdtempSync(join(tmpdir(), "sentix-ai-verify-"));

/** Collected failures — reported together so one run shows everything that is wrong. */
const failures = [];
/** Records a failed expectation without aborting, so later checks still run. */
function expect(condition, message) {
  if (!condition) failures.push(message);
}

/** Runs a command and returns trimmed stdout; stderr is inherited so npm errors stay visible. */
function run(cmd, args, cwd) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

try {
  // ── 1. Pack (real prepack/postpack hooks run here) ───────────────────────────────────────
  const packDir = join(workDir, "pack");
  mkdirSync(packDir);
  const tarball = join(packDir, run("npm", ["pack", "--silent", "--pack-destination", packDir], apiDir).split("\n").pop());

  // ── 2. Inspect the tarball contents ──────────────────────────────────────────────────────
  const files = run("tar", ["tzf", tarball]).split("\n").map((f) => f.replace(/^package\//, ""));
  const has = (path) => files.includes(path);
  for (const required of [
    "package.json",
    "LICENSE",
    "README.md",
    "NOTICE",
    "dist/index.js",
    "dist/guided-server.js",
    "dist/types.js",
    "dist/protocol.js",
    "dist/sentix.js",
    "dist/sentix.js.sri",
    "dist/sentix.min.js",
    "dist/sentix.min.js.sri",
    "node_modules/@sentix-ai/protocol/package.json",
    "node_modules/@sentix-ai/protocol/dist/index.js",
    "node_modules/@sentix-ai/types/package.json",
    "node_modules/@sentix-ai/types/dist/index.js",
  ]) {
    expect(has(required), `tarball is missing ${required}`);
  }
  const leaked = files.filter((f) => /\.test\.(js|d\.ts)/.test(f) || /^dist\/dev-/.test(f));
  expect(leaked.length === 0, `tarball contains tests / dev fixtures: ${leaked.slice(0, 5).join(", ")}`);

  // ── 3. Install into a clean consumer project and import every entry point ────────────────
  const consumer = join(workDir, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  run("npm", ["install", "--silent", "--no-audit", "--no-fund", tarball], consumer);
  // The guided entry point must work with NO model SDK installed: `ai` and `zod` are optional peer
  // dependencies, so this clean install does not contain them (B12). Importing a guided server first
  // proves that; importing `sentix-ai` itself comes after the two are installed, as an LLM-server
  // customer would do.
  writeFileSync(
    join(consumer, "check-guided.mjs"),
    `import { createSentixGuidedServer } from "sentix-ai/guided";
import { defineSentixTool } from "sentix-ai/types";
import * as protocol from "sentix-ai/protocol";
console.log(JSON.stringify({ ok: [createSentixGuidedServer, defineSentixTool].every((f) => typeof f === "function"), protocolExports: Object.keys(protocol).length }));
`,
  );
  const guided = JSON.parse(run("node", ["check-guided.mjs"], consumer));
  expect(guided.ok === true, "the guided entry point did not export the expected function without ai/zod installed");
  expect(guided.protocolExports > 0, "sentix-ai/protocol exported nothing");
  expect(!existsSync(join(consumer, "node_modules/ai")), "a guided-only install pulled in `ai`; it must stay an optional peer dependency");

  const apiPackage = JSON.parse(readFileSync(join(apiDir, "package.json"), "utf8"));
  run(
    "npm",
    ["install", "--silent", "--no-audit", "--no-fund", `ai@${apiPackage.peerDependencies.ai}`, `zod@${apiPackage.peerDependencies.zod}`],
    consumer,
  );
  writeFileSync(
    join(consumer, "check.mjs"),
    `import { createSentixServer } from "sentix-ai";
import { createSentixGuidedServer } from "sentix-ai/guided";
import { defineSentixTool } from "sentix-ai/types";
console.log(JSON.stringify({ ok: [createSentixServer, createSentixGuidedServer, defineSentixTool].every((f) => typeof f === "function") }));
`,
  );
  const result = JSON.parse(run("node", ["check.mjs"], consumer));
  expect(result.ok === true, "a public entry point did not export the expected function");

  // ── 4. Type-check as a TypeScript consumer, under both resolution modes ────────────────────
  writeFileSync(
    join(consumer, "check.ts"),
    `import { createSentixServer } from "sentix-ai";
import { createSentixGuidedServer } from "sentix-ai/guided";
import { defineSentixTool } from "sentix-ai/types";
import type { ToolDefinition, Store, StorageAdaptor, GuidedFlow } from "sentix-ai/types";
import type { ChatEvent } from "sentix-ai/protocol";
export type Used = [typeof createSentixServer, typeof createSentixGuidedServer, typeof defineSentixTool,
  ToolDefinition, Store, StorageAdaptor, GuidedFlow, ChatEvent];
`,
  );
  const tsc = join(repoRoot, "node_modules/typescript/bin/tsc");
  // TypeScript 7 removed `node10` resolution, but consumers on older setups still use it (that is what the
  // `typesVersions` map in package.json is for), so that half is checked with TypeScript 5.9 in its own folder.
  const legacyDir = join(workDir, "legacy-typescript");
  mkdirSync(legacyDir, { recursive: true });
  writeFileSync(join(legacyDir, "package.json"), JSON.stringify({ private: true }));
  run("npm", ["install", "--silent", "--no-audit", "--no-fund", "typescript@5.9.3"], legacyDir);
  const legacyTsc = join(legacyDir, "node_modules/typescript/bin/tsc");
  for (const [module, moduleResolution, compiler] of [["NodeNext", "NodeNext", tsc], ["CommonJS", "node10", legacyTsc]]) {
    try {
      execFileSync(
        "node",
        [compiler, "--noEmit", "--strict", "--esModuleInterop", "--skipLibCheck", "--target", "ES2022", "--module", module,
         "--moduleResolution", moduleResolution, "--types", "node", "--typeRoots", join(repoRoot, "node_modules/@types"),
         "check.ts"],
        { cwd: consumer, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    } catch (error) {
      failures.push(`TypeScript consumer check failed (moduleResolution ${moduleResolution}):\n${String(error.stdout ?? error.message).split("\n").slice(0, 8).join("\n")}`);
    }
  }

  const installed = JSON.parse(readFileSync(join(consumer, "node_modules/sentix-ai/package.json"), "utf8"));
  console.log(`verified ${installed.name}@${installed.version}: ${files.length} files in tarball`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.error(`\nrelease:verify FAILED:\n - ${failures.join("\n - ")}`);
  process.exit(1);
}
console.log("release:verify passed");
