import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import type { ChatbotServerConfig, Store, ToolDefinition } from "@sentix-ai/types";
import { validateStartupConfig } from "./validate.js";

function baseConfig(overrides: Partial<ChatbotServerConfig> = {}): ChatbotServerConfig {
  return {
    tools: [],
    systemPrompt: "Base prompt.",
    ai: { model: "fake-model" as never },
    ...overrides,
  };
}

function fakeTool(overrides: Partial<ToolDefinition> = {}): ToolDefinition {
  return { name: "t", description: "d", inputSchema: z.object({}), async execute() { return {}; }, ...overrides };
}

class FakeStore implements Store {
  async get() { return undefined; }
  async set() {}
  async incr() { return 1; }
  async delete() {}
}

let errors: string[];
let warns: string[];
let infos: string[];
let originalError: typeof console.error;
let originalWarn: typeof console.warn;
let originalInfo: typeof console.info;
let originalNodeEnv: string | undefined;

beforeEach(() => {
  errors = [];
  warns = [];
  infos = [];
  originalError = console.error;
  originalWarn = console.warn;
  originalInfo = console.info;
  originalNodeEnv = process.env.NODE_ENV;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  console.warn = (...args: unknown[]) => warns.push(args.join(" "));
  console.info = (...args: unknown[]) => infos.push(args.join(" "));
});

afterEach(() => {
  console.error = originalError;
  console.warn = originalWarn;
  console.info = originalInfo;
  process.env.NODE_ENV = originalNodeEnv;
});

describe("validateStartupConfig — errors", () => {
  it("a requiresAuth tool with no verifyAuth configured", () => {
    validateStartupConfig(baseConfig({ tools: [fakeTool({ requiresAuth: true })] }));
    assert.equal(errors.some((m) => m.includes("requiresAuth: true")), true);
  });

  it("no error when requiresAuth tools exist AND verifyAuth is configured", () => {
    validateStartupConfig(baseConfig({ tools: [fakeTool({ requiresAuth: true })], verifyAuth: async () => ({}) }));
    assert.equal(errors.some((m) => m.includes("requiresAuth: true")), false);
  });

  it("allowedOrigins unset outside local dev (NODE_ENV=production)", () => {
    process.env.NODE_ENV = "production";
    validateStartupConfig(baseConfig());
    assert.equal(errors.some((m) => m.includes("allowedOrigins is unset")), true);
  });

  it("no error for allowedOrigins unset when NODE_ENV is not production", () => {
    process.env.NODE_ENV = "development";
    validateStartupConfig(baseConfig());
    assert.equal(errors.some((m) => m.includes("allowedOrigins is unset")), false);
  });

  it("whatsapp configured without appSecret", () => {
    validateStartupConfig(baseConfig({ whatsapp: { appSecret: "", accessToken: "x", phoneNumberId: "y", verifyToken: "z" } }));
    assert.equal(errors.some((m) => m.includes("appSecret is missing")), true);
  });

  it("whatsapp configured without verifyToken", () => {
    validateStartupConfig(baseConfig({ whatsapp: { appSecret: "s", accessToken: "x", phoneNumberId: "y", verifyToken: "" } }));
    assert.equal(errors.some((m) => m.includes("verifyToken is missing")), true);
  });
});

describe("validateStartupConfig — warnings", () => {
  it("rateLimits configured with the default (non-shared) Store", () => {
    validateStartupConfig(baseConfig({ gateway: { rateLimits: { perSession: { limit: 10, windowSeconds: 60 } } } }));
    assert.equal(warns.some((m) => m.includes("no shared Store instance")), true);
  });

  it("no warning when rateLimits is configured alongside a real Store instance", () => {
    validateStartupConfig(baseConfig({ store: new FakeStore(), gateway: { rateLimits: { perSession: { limit: 10, windowSeconds: 60 } } } }));
    assert.equal(warns.some((m) => m.includes("no shared Store instance")), false);
  });

  it("a moderation category explicitly disabled", () => {
    validateStartupConfig(baseConfig({ guardrails: { moderation: { categories: { violence: "off" } } } }));
    assert.equal(warns.some((m) => m.includes("violence")), true);
  });

  it('allowedOrigins: "*"', () => {
    validateStartupConfig(baseConfig({ security: { allowedOrigins: "*" } }));
    assert.equal(warns.some((m) => m.includes('allowedOrigins is "*"')), true);
  });

  it("whatsapp configured without a storageAdaptor", () => {
    validateStartupConfig(baseConfig({ whatsapp: { appSecret: "s", accessToken: "x", phoneNumberId: "y", verifyToken: "z" } }));
    assert.equal(warns.some((m) => m.includes("no storageAdaptor is set")), true);
  });

  it("no warning when whatsapp is configured alongside a storageAdaptor", () => {
    validateStartupConfig(
      baseConfig({
        whatsapp: { appSecret: "s", accessToken: "x", phoneNumberId: "y", verifyToken: "z" },
        storageAdaptor: { async saveMessage() {}, async loadConversation() { return null; }, async saveFeedback() {}, async deleteConversation() {} },
      }),
    );
    assert.equal(warns.some((m) => m.includes("no storageAdaptor is set")), false);
  });
});

describe("validateStartupConfig — info", () => {
  it("no storageAdaptor configured", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("client-held")), true);
  });

  it("no transcriptSigningSecret configured", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("ephemeral one was generated")), true);
  });

  it("no info about the ephemeral secret when one is explicitly configured", () => {
    validateStartupConfig(baseConfig({ security: { transcriptSigningSecret: "a-real-secret" } }));
    assert.equal(infos.some((m) => m.includes("ephemeral one was generated")), false);
  });

  it("content moderation is on by default", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("Content moderation is on by default")), true);
  });

  it("no info about moderation when every category is explicitly turned off", () => {
    validateStartupConfig(
      baseConfig({
        guardrails: { moderation: { categories: { violence: "off", hate: "off", self_harm: "off", sexual: "off", harassment: "off" } } },
      }),
    );
    assert.equal(infos.some((m) => m.includes("Content moderation is on by default")), false);
  });

  it("attachment integrity verification is on by default", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("Attachment integrity verification is on by default")), true);
  });

  it("no info about attachment integrity verification when explicitly disabled", () => {
    validateStartupConfig(baseConfig({ guardrails: { attachmentSecurity: { verifyIntegrity: false } } }));
    assert.equal(infos.some((m) => m.includes("Attachment integrity verification is on by default")), false);
  });

  it("defaulting maxResponseTokens when unconfigured", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("maxResponseTokens")), true);
  });

  it("no info about maxResponseTokens when explicitly configured", () => {
    validateStartupConfig(baseConfig({ guardrails: { executionLimits: { maxResponseTokens: 500 } } }));
    assert.equal(infos.some((m) => m.includes("maxResponseTokens")), false);
  });

  it("defaulting maxUserInputTokens when unconfigured", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("maxUserInputTokens")), true);
  });

  it("defaulting turnBudgetMs when unconfigured", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("turnBudgetMs")), true);
  });

  it("no info about turnBudgetMs when explicitly configured", () => {
    validateStartupConfig(baseConfig({ gateway: { timeouts: { turnBudgetMs: 30_000 } } }));
    assert.equal(infos.some((m) => m.includes("turnBudgetMs")), false);
  });

  it("notes topicScope is prompt-only when configured", () => {
    validateStartupConfig(baseConfig({ guardrails: { topicScope: "a hair salon's booking assistant" } }));
    assert.equal(infos.some((m) => m.includes("topicScope")), true);
  });

  it("no info about topicScope when not configured", () => {
    validateStartupConfig(baseConfig());
    assert.equal(infos.some((m) => m.includes("no classifier backstop")), false);
  });
});
