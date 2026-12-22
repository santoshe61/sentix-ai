import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ChatbotServerConfig } from "@sentix-ai/types";

/**
 * A customer's `chatbot.config.js` may export either a ready-built `ChatbotServerConfig`, or a
 * (possibly async) function that builds one — the function form exists for the same reason
 * `ChatbotServerConfig.ai.model` itself is a pre-constructed value rather than a `{provider,
 * model}` pair (`backend-config.ts`'s own doc comment on `AiConfig.model`): sometimes building
 * the config needs to *do* something first (read a secret from a vault, ping a health check)
 * that a static object literal can't express.
 */
export type ChatbotConfigModule =
  | ChatbotServerConfig
  | (() => ChatbotServerConfig | Promise<ChatbotServerConfig>);

/**
 * Resolves, imports, and (if it's a function) invokes the customer's config module for the
 * Standalone hosting adapter (the design doc → "## Hosting modes": "customer has no
 * app — we ship a Dockerfile + thin node bootstrap script"). Split out from `bootstrap.ts`
 * itself so this half — the part with real logic worth getting right (path resolution, the
 * object-vs-function contract, error messages a customer debugging a broken container actually
 * needs) — is unit-testable without spinning up a real `http.Server`.
 *
 * @param configPath - Absolute or cwd-relative path to the config file. Resolved against
 *   `process.cwd()` (the container's working directory in the shipped `Dockerfile`, or wherever
 *   the bootstrap script is invoked from), not against this file's own location — the whole
 *   point is loading *the customer's* file, which lives outside this package entirely.
 * @throws A descriptive `Error` (never the raw `import()` failure alone) when the file can't be
 *   found/imported, has no default export, or its default export is neither an object nor a
 *   function — a customer's first real signal that something's misconfigured should be legible,
 *   not a bare "Cannot find module" three frames deep in a stack trace.
 */
export async function loadChatbotConfig(configPath: string): Promise<ChatbotServerConfig> {
  const resolvedPath = path.resolve(process.cwd(), configPath);
  const moduleUrl = pathToFileURL(resolvedPath).href;

  let imported: Record<string, unknown>;
  try {
    imported = (await import(moduleUrl)) as Record<string, unknown>;
  } catch (caught) {
    throw new Error(
      `Could not load chatbot config from "${resolvedPath}" (set via CHATBOT_CONFIG_PATH, ` +
        `default "./chatbot.config.js"): ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  }

  const exported = imported.default as ChatbotConfigModule | undefined;
  if (exported === undefined) {
    throw new Error(`"${resolvedPath}" has no default export — expected a ChatbotServerConfig object or a function returning one`);
  }

  const config = typeof exported === "function" ? await exported() : exported;
  if (!config || typeof config !== "object") {
    throw new Error(`"${resolvedPath}"'s default export resolved to a non-object — expected a ChatbotServerConfig`);
  }
  return config;
}
