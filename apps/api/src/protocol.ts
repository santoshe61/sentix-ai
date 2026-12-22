/**
 * Public `sentix-ai/protocol` entry point — the versioned Chat Protocol contract
 * (envelope, events, identifiers, UI block schema, token estimator) re-exported from the
 * internal `@sentix-ai/protocol` workspace package.
 *
 * Why this file exists: same reason as `./types.ts` — `@sentix-ai/protocol` is bundled inside the
 * published `sentix-ai` tarball and is not independently installable, so a custom channel
 * adapter or storage adaptor that needs protocol types imports them from here:
 * `import type { ChatTurnRequest } from "sentix-ai/protocol"`.
 */
export * from "@sentix-ai/protocol";
