import type { ChatbotConfigOptions } from "@sentix-ai/types";
import { ChatbotWidgetImpl } from "./widget.js";

/**
 * Public entry point. This module's *default* export is deliberately the only value export —
 * `vite.config.ts`'s `lib.name: "Chatbot"` IIFE build maps a single default export straight onto
 * `window.Chatbot`, matching the documented usage exactly: `const chatbot = new
 * window.Chatbot(configOptions)` (the design doc → "## frontend"). Adding a second named
 * export alongside it would make Rollup's IIFE output an object (`{ default, Chatbot }`) instead
 * of the class itself — `window.Chatbot` would stop being constructible. Anyone importing
 * `@sentix-ai/ui` as a package (the demo app, a bundler-based integration) uses a default import:
 * `import Chatbot from "@sentix-ai/ui"`.
 */
export default class Chatbot extends ChatbotWidgetImpl {
  constructor(configOptions: ChatbotConfigOptions) {
    super(configOptions);
  }
}

export type { ChatbotConfigOptions } from "@sentix-ai/types";
