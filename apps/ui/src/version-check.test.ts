import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { encodeHandshake, VERSION_PREFIX_BYTES, type HandshakeInfo } from "@sentix-ai/protocol";
import {
  buildMismatchMessage,
  checkVersionFirst,
  compareVersions,
  readServerVersion,
  resetVersionCheckForTests,
  runVersionCheck,
} from "./version-check.js";

const INFO: HandshakeInfo = {
  version: "0.4.0",
  maxUserInputTokens: 2000,
  maxResponseTokens: 1024,
  turnBudgetMs: 60_000,
  maxAttachmentRequestBytes: 1024,
  attachmentsEnabled: false,
  moderationEnabled: false,
  topicScopeConfigured: false,
  serverHeldHistory: false,
};

/** A body the way the server sends it, as a standalone ArrayBuffer for `Response`. */
const body = (info: HandshakeInfo): ArrayBuffer => encodeHandshake(info).slice().buffer as ArrayBuffer;

const originalFetch = globalThis.fetch;
const originalWarn = console.warn;
let warnings: unknown[][] = [];
let fetchCalls: string[] = [];

/** Stubs `fetch` with one response and records the URLs asked for. */
function stubFetch(make: () => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: unknown) => {
    fetchCalls.push(String(input));
    return make();
  }) as typeof fetch;
}

beforeEach(() => {
  warnings = [];
  fetchCalls = [];
  resetVersionCheckForTests();
  console.warn = (...args: unknown[]) => void warnings.push(args);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.warn = originalWarn;
});

describe("compareVersions", () => {
  it("reports the most significant part that differs", () => {
    assert.equal(compareVersions("1.2.3", "1.2.3"), "same");
    assert.equal(compareVersions("1.2.3", "1.2.4"), "patch");
    assert.equal(compareVersions("1.2.3", "1.3.0"), "minor");
    assert.equal(compareVersions("1.2.3", "2.0.0"), "major");
  });
  it("ignores a prerelease tag and returns null for non-versions", () => {
    assert.equal(compareVersions("1.2.3-beta.1", "1.2.3"), "same");
    assert.equal(compareVersions("1.2.3", "latest"), null);
    assert.equal(compareVersions("", ""), null);
  });
});

describe("readServerVersion", () => {
  it("agrees with the protocol encoder (the two copies of the prefix layout must match)", () => {
    for (const version of ["0.0.1", "1.2.3", "10.200.3000"]) {
      assert.equal(readServerVersion(encodeHandshake({ ...INFO, version })), version);
    }
  });
  it("reads only the prefix, so a body with a different tail still works", () => {
    const bytes = encodeHandshake({ ...INFO, version: "7.8.9" });
    assert.equal(readServerVersion(bytes.slice(0, VERSION_PREFIX_BYTES)), "7.8.9");
    assert.equal(readServerVersion(new Uint8Array([...bytes, 1, 2, 3])), "7.8.9");
  });
  it("returns null when the body is too short", () => {
    assert.equal(readServerVersion(new Uint8Array(3)), null);
  });
});

describe("runVersionCheck", () => {
  it("prints one bold warning with the fixed script tag when versions differ", async () => {
    stubFetch(() => new Response(body(INFO), { status: 200 }));
    await runVersionCheck("https://bot.example.com/api/", "0.3.0");
    assert.deepEqual(fetchCalls, ["https://bot.example.com/api/handshake"]);
    assert.equal(warnings.length, 1);
    const [message, style] = warnings[0] as [string, string];
    assert.ok(message.startsWith("%c[sentix-ai] Widget 0.3.0 does not match server 0.4.0"));
    assert.ok(message.includes("https://cdn.jsdelivr.net/npm/sentix-ai@0.4.0/dist/sentix.min.js"));
    assert.equal(style, "font-weight:bold");
  });

  it("says 'incompatible major version' for a major difference, and still only warns", async () => {
    stubFetch(() => new Response(body({ ...INFO, version: "1.0.0" }), { status: 200 }));
    await runVersionCheck("https://bot.example.com", "0.9.9");
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0][0]), /incompatible major version/);
  });

  it("is silent when the versions match", async () => {
    stubFetch(() => new Response(body(INFO), { status: 200 }));
    await runVersionCheck("https://bot.example.com", "0.4.0");
    assert.equal(warnings.length, 0);
  });

  it("is silent for a dev build, without even calling the server", async () => {
    stubFetch(() => new Response(body(INFO), { status: 200 }));
    await runVersionCheck("https://bot.example.com", "0.0.0-dev");
    assert.equal(fetchCalls.length, 0);
    assert.equal(warnings.length, 0);
  });

  it("is silent and does not throw on a network error, a non-OK response or garbage bytes", async () => {
    stubFetch(() => {
      throw new Error("offline");
    });
    await runVersionCheck("https://a.example.com", "0.3.0");
    stubFetch(() => new Response(null, { status: 404 }));
    await runVersionCheck("https://b.example.com", "0.3.0");
    stubFetch(() => new Response(new Uint8Array([1, 2]).buffer as ArrayBuffer, { status: 200 }));
    await runVersionCheck("https://c.example.com", "0.3.0");
    assert.equal(warnings.length, 0);
  });

  it("checks each apiUrl only once", async () => {
    stubFetch(() => new Response(body(INFO), { status: 200 }));
    await runVersionCheck("https://bot.example.com", "0.3.0");
    await runVersionCheck("https://bot.example.com", "0.3.0");
    assert.equal(fetchCalls.length, 1);
    assert.equal(warnings.length, 1);
  });
});

describe("checkVersionFirst", () => {
  it("returns the very same options object", () => {
    const options = { connection: { apiUrl: "" } };
    assert.equal(checkVersionFirst(options), options);
  });

  it("never throws on garbage options", () => {
    for (const garbage of [undefined, null, 42, "x", {}, { connection: null }, { connection: { apiUrl: 5 } }]) {
      assert.doesNotThrow(() => checkVersionFirst(garbage));
    }
  });

  it("does nothing for the dev build version used in tests (no Vite define)", () => {
    stubFetch(() => new Response(body(INFO), { status: 200 }));
    checkVersionFirst({ connection: { apiUrl: "https://bot.example.com" } });
    assert.equal(fetchCalls.length, 0);
  });

  it("runs before a constructor that throws (the 'runs first' guarantee)", async () => {
    stubFetch(() => new Response(body(INFO), { status: 200 }));
    class BreaksOnStartup {
      constructor(_options: unknown) {
        throw new Error("startup broke");
      }
    }
    class Widget extends BreaksOnStartup {
      constructor(options: { connection: { apiUrl: string } }) {
        // Same shape as apps/ui/src/index.ts: the check is an argument of super(). The unit tests have
        // no Vite define, so runVersionCheck is called with an explicit widget version instead.
        super((void runVersionCheck(options.connection.apiUrl, "0.3.0"), options));
      }
    }
    assert.throws(() => new Widget({ connection: { apiUrl: "https://bot.example.com" } }), /startup broke/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(warnings.length, 1);
    assert.match(String(warnings[0][0]), /does not match server 0\.4\.0/);
  });
});

describe("buildMismatchMessage", () => {
  it("names both versions and the fix", () => {
    const message = buildMismatchMessage("0.3.0", "0.3.5", "patch");
    assert.match(message, /Widget 0\.3\.0 does not match server 0\.3\.5 \(patch version difference\)/);
    assert.match(message, /sentix-ai@0\.3\.5\/dist\/sentix\.min\.js$/);
  });
});
