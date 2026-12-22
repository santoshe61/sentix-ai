# Guardrails options

Everything in this doc is real, already-built config — no proposed/future options included. See
`packages/types/src/guardrails.ts` and `packages/types/src/gateway.ts` for the exact types this
walks through, and `README.md` → "#### Content moderation" / "#### Attachment security" for the
narrower how-to-wire-it-up version of the first two sections below. This doc is the "what exists
and which combination fits my use case" version.

## The four independent guardrail groups

`ChatbotServerConfig.guardrails` has four groups — independent because they don't share the same
tradeoffs (see `GuardrailsConfig`'s own doc comment):

### 1. `executionLimits` — safe defaults for everyone, no judgment call needed

```ts
guardrails: {
  executionLimits: {
    maxToolCallIterations: 8,     // caps a single turn's tool-call loop
    maxResponseTokens: 2000,      // caps one generation's output length
    maxUserInputTokens: 2500,     // caps an end user's own message before the model ever sees it
  },
}
```

Unlike moderation, there's no reasonable use case where you'd want these *off* — they exist to
bound cost/latency on a runaway tool-call loop, an unexpectedly long generation, or a
pathologically large paste into the composer, not to make a content judgment. All three have
sensible built-in defaults (`turn-pipeline.ts`'s `DEFAULT_MAX_TOOL_CALL_ITERATIONS`/
`DEFAULT_MAX_RESPONSE_TOKENS`/`DEFAULT_MAX_USER_INPUT_TOKENS`) even if you never set this block at
all — `config/validate.ts` prints a `console.info` naming whichever defaults are actually in
effect. `maxResponseTokens`/`maxUserInputTokens` are both counted via `@sentix-ai/protocol`'s
`estimateTokens` — a minimal, zero-dependency approximation (`Math.ceil(text.length / 4)`), not
real model tokenization; close enough to stop pathological input/output without a per-provider
tokenizer dependency.

### 2. `topicScope` — keep the bot answering only what it's actually for

```ts
guardrails: {
  topicScope: "a hair salon's appointment booking and customer support assistant",
}
```

A plain string, injected into every turn's system prompt as a "stay within this, politely decline
and redirect anything else" instruction — without it, nothing stops a support bot from happily
"teaching Python" or writing an unrelated essay just because it was asked. **Prompt-only,
deliberately**: no classifier backstop in this pass, so it costs nothing extra (no added
latency/model call), but it's bypassable the same way any pure-instruction defense is — a
determined prompt-injection attempt can sometimes talk the model past it. Treat it as an on-brand
nudge that closes the *common* case, not a hard guarantee; `config/validate.ts` prints a
`console.info` reminder of this whenever it's configured.

### 3. `moderation` — categories, not one on/off switch

On by default, five categories (`violence`, `hate`, `self_harm`, `sexual`, `harassment`), each
independently set to `"strict" | "moderate" | "off"` — a single strict policy doesn't fit every
bot. Every category not mentioned stays at `"moderate"`.

```ts
guardrails: {
  moderation: {
    categories: {
      violence: "strict",
      sexual: "off",       // e.g. a medical/health bot's own legitimate domain
      spam: "moderate",    // your own category, beyond the five built-in defaults
    },
  },
}
```

Reuses your own configured `ai.model` — a second model call per check (once for the user's input,
once per assistant text segment on the way out), zero new dependency. **Fails open** on a
flaky/unparseable classifier response: a best-effort layer, not a hard guarantee. Set every
category to `"off"` to disable moderation entirely.

### 4. `attachmentSecurity` — bytes-vs-claims, a different kind of check entirely

Not a content judgment at all — whether an attachment's *actual bytes* are what the widget
claimed about them:

```ts
guardrails: {
  attachmentSecurity: {
    verifyIntegrity: true,   // on by default — magic-byte + declared-size check, zero dependency
    scanAttachment: async (file) => {
      const result = await yourAntivirusService.scan(file.data);
      return { clean: result.isClean, reason: result.isClean ? undefined : result.signature };
    },
  },
}
```

`verifyIntegrity` **fails closed** — a mismatch rejects the whole turn with an
`"attachment"`-category `ChatError`, telling the user to re-upload; it's treated as a strong
signal of corruption or a tampered client, not something to log and continue past.
`scanAttachment` is absent by default (a real scanner is a genuine external dependency this
framework won't bundle) and **fails open** on its own error — the opposite bias from
`verifyIntegrity`, deliberately: availability over blocking on a flaky third-party dependency. A
security-conscious deployment wanting the opposite should have its own implementation treat
failures as `{ clean: false }`.

## Adjacent to guardrails, but a different config surface: `GatewayConfig`

Rate/cost/timeout limits live on `ChatbotServerConfig.gateway`, not `guardrails` — a policy
question ("how much can this cost/how long can it run"), not a content judgment:

```ts
gateway: {
  rateLimits: {
    perSession: { limit: 20, windowSeconds: 3600 },   // per conversationId
    perUser: { limit: 100, windowSeconds: 3600 },      // per authenticated authUser (needs verifyAuth)
    perIp: { limit: 50, windowSeconds: 3600 },
    perTool: { sendMoneyTool: { limit: 3, windowSeconds: 86400 } },
  },
  costLimits: { maxLlmCostPerTurn: 0.50 },
  timeouts: { requestMs: 30_000, llmCallMs: 15_000, toolMs: 10_000, turnBudgetMs: 45_000 },
  maxAttachmentRequestBytes: 25 * 1024 * 1024,  // 25MB default
}
```

`perUser` needs `verifyAuth` configured — it's keyed off the resolved `authUser`, not just any
caller. Without a shared `Store` across instances, every rate limit above degrades to
per-instance-only, silently — see the design doc → "## Multi-instance deployment".
`timeouts.turnBudgetMs` bounds the *whole* turn's wall-clock time (every gate, tool call, and
generation step combined) — distinct from `timeouts.toolMs`, which only bounds a single tool
call. Defaults to `turn-pipeline.ts`'s `DEFAULT_TURN_BUDGET_MS` (60s) if unset.

## Debugging what's actually sent to the model

Separate from every guardrail above — an opt-in observability hook, not a limit or a check:
`server.on("promptExchange", (e) => console.log(e))` logs the real system prompt, message
history, and raw model response for every generation call a turn makes (and every moderation
classifier call, if moderation is on) — `packages/types/src/server-events.ts`'s
`PromptExchangeEventPayload`. Deliberately a separate event from `llmCall` (usage/billing data) so
a metrics pipeline listening to `llmCall` never has to also receive potentially large/sensitive
conversation content it didn't ask for. Whatever you do with those logs (write to a file, ship to
an aggregator, ...) is subject to your own data-handling obligations, same as anywhere else this
framework hands you real conversation content.

## Config recipes by use case

Starting points, not prescriptions — from the design doc's own `# Use cases` list. Adjust
categories/limits to your actual domain; these are reasonable defaults, not a compliance
guarantee.

**Customer support bot (appliance repair, order status, ...)**
```ts
guardrails: {
  moderation: { categories: { harassment: "strict" } },  // support chats can get heated
  executionLimits: { maxToolCallIterations: 6 },
  topicScope: "appliance repair support: tickets, order status, warranty questions",
},
gateway: { rateLimits: { perSession: { limit: 30, windowSeconds: 3600 } } },
```
Support conversations are usually short and transactional — a modest `perSession` limit catches
runaway/abusive sessions without punishing a legitimately long troubleshooting thread.
`topicScope` is what keeps this bot from being talked into unrelated general-knowledge questions
or writing tasks — the exact "hair salon bot teaching Python" failure mode this option exists to
close.

**Sales bot (lead qualification, product Q&A)**
```ts
guardrails: {
  moderation: { categories: { sexual: "strict", violence: "strict" } },
  executionLimits: { maxResponseTokens: 1500 },  // sales replies should stay concise
},
gateway: { costLimits: { maxLlmCostPerTurn: 0.25 } },  // high volume, keep per-turn cost bounded
```
Sales bots tend to run at higher volume with less individual scrutiny per conversation than
support — a tighter `maxLlmCostPerTurn` matters more here than a tight rate limit.

**Marketing bot (public-facing, high anonymous traffic)**
```ts
guardrails: {
  moderation: { categories: { violence: "strict", hate: "strict", sexual: "strict" } },
},
gateway: {
  rateLimits: { perIp: { limit: 20, windowSeconds: 3600 } },  // likely no verifyAuth — key on IP
},
security: { allowedOrigins: ["https://your-marketing-site.example"] },
```
Public, likely unauthenticated traffic (no `verifyAuth`, so no `perUser` limiting available) —
`perIp` and strict `allowedOrigins` do the work `perUser` would otherwise do elsewhere.

**E-commerce bot (order lookup, returns, recommendations)**
```ts
guardrails: {
  attachmentSecurity: { verifyIntegrity: true },  // e.g. "here's a photo of the damaged item"
  executionLimits: { maxToolCallIterations: 10 }, // order/inventory lookups can chain a few calls
},
gateway: {
  rateLimits: { perTool: { issueRefund: { limit: 2, windowSeconds: 86400 } } },
},
```
A tool that moves money or issues refunds is exactly what `perTool` rate limiting exists for —
independent of the conversation's own overall rate limit.

## Where this doesn't help: consequential decisions need re-verified authoritative state

No amount of guardrails config substitutes for the rule stated in the design doc → "##
Trust model": **no consequential tool may make an authorization, financial, fulfillment,
entitlement, or state-transition decision solely from transcript content.** A `perTool` rate limit
on `issueRefund` bounds *how often* it can fire; it says nothing about whether a given call is
*legitimate* — that's the tool's own `execute()` re-checking your authoritative system, every
time, guardrails config or not.
