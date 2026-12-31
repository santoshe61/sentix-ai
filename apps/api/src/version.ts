import { createRequire } from "node:module";

/**
 * The `sentix-ai` version this process runs (`major.minor.patch`, possibly with a prerelease tag).
 *
 * Read from the package's own `package.json` at startup rather than baked in at build time: the
 * installed package's `package.json` is, by definition, the version that was published, so this
 * can never disagree with what npm (and therefore the CDN) calls this release. The widget gets the
 * same number from the handshake and compares it with its own build version (see
 * `apps/ui/src/version-check.ts`).
 *
 * `createRequire` is used instead of a JSON import so no `resolveJsonModule` / import-attribute
 * support is needed. From both `src/` (ts) and `dist/` (compiled) this file sits one level below
 * the package root, so `../package.json` is the right path in both.
 */
export const SENTIX_VERSION: string = (createRequire(import.meta.url)("../package.json") as { version: string }).version;
