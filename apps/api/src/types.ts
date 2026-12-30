/**
 * Public `sentix-ai/types` entry point — every customer-authored plug-in contract
 * (`defineSentixTool`, `Tool`, `Store`, `StorageAdaptor`, `ChannelAdapter`, `VerifyAuth`,
 * `GuidedFlow`, the config shapes, ...) re-exported from the internal `@sentix-ai/types`
 * workspace package.
 *
 * Why this file exists: `sentix-ai` is the single package a customer installs. The
 * `@sentix-ai/types` workspace is bundled *inside* the published tarball (see
 * `scripts/package-widget.mjs` → "vendored workspace packages") rather than published on its
 * own, so a customer's own code cannot `import ... from "@sentix-ai/types"` — that name is not
 * resolvable from their project. This subpath is the supported way to reach the same
 * declarations: `import { defineSentixTool } from "sentix-ai/types"`.
 */
export * from "@sentix-ai/types";
