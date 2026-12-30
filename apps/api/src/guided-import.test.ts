import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

/**
 * Proves the `sentix-ai/guided` entry can be loaded without the AI SDK or zod being
 * resolvable at all, which is the whole point of the subpath: a consumer who only wants guided
 * mode should not pay for (or need) those packages.
 *
 * It runs a child Node process with a module-resolution hook that throws for `ai`, `zod` and
 * `@ai-sdk/*`, then imports the built entry. A second run does the same with the main entry as a
 * control: that one must fail, otherwise the hook is not actually blocking anything and the
 * first result would prove nothing.
 */

const BLOCKED = "^(ai|zod|@ai-sdk/.*)$";

/** Imports `entryUrl` in a fresh process with the blocking hook installed. */
function importWithBlockedModules(entryUrl: string): { status: number | null; output: string } {
  const hooks = `export async function resolve(specifier, context, next) {
    if (new RegExp(${JSON.stringify(BLOCKED)}).test(specifier)) throw new Error("BLOCKED:" + specifier);
    return next(specifier, context);
  }`;
  const script = `
    import { register } from "node:module";
    register("data:text/javascript," + encodeURIComponent(${JSON.stringify(hooks)}));
    const mod = await import(process.argv[1]);
    console.log("LOADED:" + Object.keys(mod).sort().join(","));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, entryUrl], { encoding: "utf8" });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("sentix-ai/guided import graph", () => {
  it("loads with ai, zod and @ai-sdk/* blocked, and exposes the public API", () => {
    const entry = new URL("./guided-server.js", import.meta.url).href;
    const result = importWithBlockedModules(entry);
    assert.equal(result.status, 0, result.output);
    assert.match(result.output, /LOADED:/);
    for (const name of ["createSentixGuidedServer", "validateFlow", "GuidedFlowError", "createBuiltinMatcher"]) {
      assert.ok(result.output.includes(name), `missing export ${name}: ${result.output}`);
    }
  });

  it("control: the main entry does fail under the same blocking, so the hook really blocks", () => {
    const entry = new URL("./index.js", import.meta.url).href;
    const result = importWithBlockedModules(entry);
    assert.notEqual(result.status, 0);
    assert.match(result.output, /BLOCKED:/);
  });
});
