// Copy this to sentix.config.js in your own deployment directory (alongside Dockerfile and
// package.json — see Dockerfile's own header comment) and fill in your real tools/system prompt.
//
// Contract (apps/api/src/standalone/load-config.ts, in the sentix-ai repository): the default
// export is either a SentixServerConfig object, or a (possibly async) function returning one —
// the function form is for when building the config needs to *do* something first, e.g. reading
// a secret from a vault.
//
// Whatever packages you import here (an AI SDK provider, zod, your own API client library) must
// also be listed in this directory's own package.json "dependencies" — the shipped Dockerfile
// runs a plain `npm install` in this directory, it doesn't know about anything else.

import { z } from "zod";
import { openai } from "@ai-sdk/openai";
import { defineSentixTool } from "sentix-ai/types";

const getDuesStatus = defineSentixTool({
  name: "getDuesStatus",
  description: "Looks up a member's outstanding dues by member id.",
  inputSchema: z.object({ memberId: z.string() }),
  outputSchema: z.object({ amountDue: z.number(), currency: z.string() }),
  async execute(input) {
    return { amountDue: 0, currency: "INR" }; // call your own API/DB here
  },
});

/** @type {import("sentix-ai/types").SentixServerConfig} */
export default {
  tools: [getDuesStatus],
  systemPrompt: "You are a helpful support assistant.",
  ai: { model: openai(process.env.OPENAI_MODEL ?? "gpt-4o") },
  security: {
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
  },
};
