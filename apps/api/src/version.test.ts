import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SENTIX_VERSION } from "./version.js";

test("SENTIX_VERSION is the version in the package's own package.json", () => {
  const pkg = createRequire(import.meta.url)("../package.json") as { name: string; version: string };
  assert.equal(pkg.name, "sentix-ai");
  assert.equal(SENTIX_VERSION, pkg.version);
});

test("SENTIX_VERSION starts with major.minor.patch (what the handshake encodes)", () => {
  assert.match(SENTIX_VERSION, /^\d+\.\d+\.\d+/);
});
