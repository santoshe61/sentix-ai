import type { SentixConfigOptions } from "@sentix-ai/types";
import { SentixWidgetImpl } from "./widget.js";
import { checkVersionFirst } from "./version-check.js";

/**
 * Public entry point. This module's *default* export is deliberately the only value export —
 * `vite.config.ts`'s `lib.name: "SentixAI"` IIFE build maps a single default export straight onto
 * `window.SentixAI`, matching the documented usage exactly: `const chatbot = new
 * window.SentixAI(configOptions)` (the design doc → "## frontend"). Adding a second named
 * export alongside it would make Rollup's IIFE output an object (`{ default, SentixAI }`) instead
 * of the class itself — `window.SentixAI` would stop being constructible. Anyone importing
 * `@sentix-ai/ui` as a package (the demo app, a bundler-based integration) uses a default import:
 * `import SentixAI from "@sentix-ai/ui"`.
 */
export default class SentixAI extends SentixWidgetImpl {
  constructor(configOptions: SentixConfigOptions) {
    // `checkVersionFirst` is an argument, so it runs BEFORE the widget's constructor: a breaking
    // change that makes startup throw can then no longer hide the version-mismatch warning.
    super(checkVersionFirst(configOptions));
  }
}

export type { SentixConfigOptions } from "@sentix-ai/types";
