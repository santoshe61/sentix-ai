import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadChatbotConfig } from "./load-config.js";

/**
 * Real files in a real temp directory, imported via real dynamic `import()` — this is
 * `load-config.ts`'s entire job (path resolution + `import()` + the object-vs-function
 * contract), so a mock filesystem/import would just re-describe the function instead of testing
 * it. `.mjs` extension: these run under plain Node `import()`, not this package's own `ts-node`/
 * `tsc` pipeline, so they must already be valid ESM JS.
 */
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "chatbot-config-test-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("loadChatbotConfig", () => {
  it("loads a plain object default export", async () => {
    await writeFile(path.join(dir, "chatbot.config.mjs"), `export default { systemPrompt: "hi", tools: [] };`);
    const config = await loadChatbotConfig(path.join(dir, "chatbot.config.mjs"));
    assert.equal(config.systemPrompt, "hi");
    assert.deepEqual(config.tools, []);
  });

  it("resolves a function default export, awaiting it if async", async () => {
    await writeFile(
      path.join(dir, "chatbot.config.mjs"),
      `export default async () => { return { systemPrompt: "from a function", tools: [] }; };`,
    );
    const config = await loadChatbotConfig(path.join(dir, "chatbot.config.mjs"));
    assert.equal(config.systemPrompt, "from a function");
  });

  it("throws a descriptive error when the file doesn't exist", async () => {
    await assert.rejects(loadChatbotConfig(path.join(dir, "missing.mjs")), /Could not load chatbot config/);
  });

  it("throws a descriptive error when there's no default export", async () => {
    await writeFile(path.join(dir, "chatbot.config.mjs"), `export const notDefault = {};`);
    await assert.rejects(loadChatbotConfig(path.join(dir, "chatbot.config.mjs")), /no default export/);
  });

  it("throws a descriptive error when the default export is neither an object nor a function", async () => {
    await writeFile(path.join(dir, "chatbot.config.mjs"), `export default "not a config";`);
    await assert.rejects(loadChatbotConfig(path.join(dir, "chatbot.config.mjs")), /non-object/);
  });
});
