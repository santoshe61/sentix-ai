# A multi-tenant backend: per-tenant models, usage billing and write tools

For a SaaS product where many customers ("tenants") share one deployment: each tenant may use
its own model or API key, you may meter or bill usage per tenant, tools must only ever touch
the calling tenant's data, and some tools change things (write tools). This guide shows the
pieces the framework gives you for that, in the order you need them. The same shape works for
an internal tool used by several teams, a marketplace, or a white-label product.

Nothing here is specific to an industry. The examples use neutral names (`tenantId`,
`customers`, `invoices`); replace them with your own.

## 1. One server instance, resolved per turn

Build **one** `createSentixServer()` at boot. Do not create a server per tenant: the things
that differ per tenant (identity, model, prompt, limits) are resolved on every turn from the
verified user.

```ts
import { createSentixServer } from "sentix-ai";
import type { TurnResolutionContext } from "sentix-ai/types";

export interface AppAuthUser {
  tenantId: string;
  userId: string;
  role: "owner" | "staff";
}

const server = createSentixServer<AppAuthUser>({
  tools: [/* section 3 */],
  verifyAuth: async (token) => {
    // Verify a real, signed token or session here, on the server, every time.
    const session = await verifySession(token);
    return session ? { tenantId: session.tenantId, userId: session.userId, role: session.role } : null;
  },
  systemPrompt: ({ authUser }) => `You are the assistant for ${tenantName(authUser!.tenantId)}. Never invent figures: always call the matching tool.`,
  ai: {
    model: async ({ authUser }: TurnResolutionContext<AppAuthUser>) => resolveModelFor(authUser!.tenantId),
  },
  gateway: { rateLimits: { perUser: { limit: 20, windowSeconds: 60 } } },
});
```

- `verifyAuth(token)` receives whatever the widget's `setAuth(...)` was given and returns your
  `AppAuthUser`, or `null` for an anonymous visitor. The result is a per-turn snapshot.
- `systemPrompt` and `ai.model` each accept either a plain value or a function of
  `TurnResolutionContext` (`conversationId`, `turnId`, `token`, `authUser`, `locale`). They are
  resolved once per turn, right after `verifyAuth`. Use a plain string when the prompt does
  not vary by tenant; it is simpler.
- Nothing is cached between turns, so a rotated key or a changed plan applies on the next turn.

## 2. Per-tenant model and credentials

`ai.model` takes an AI SDK `LanguageModel`. A function lets each tenant use its own provider,
model or API key (bring your own key), or a shared platform key:

```ts
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";

async function resolveModelFor(tenantId: string) {
  const plan = await loadAiPlan(tenantId); // { mode: "platform" | "byo", provider, apiKey?, model }
  const apiKey = plan.mode === "byo" ? await decryptKey(plan.apiKey) : process.env.PLATFORM_AI_KEY!;
  switch (plan.provider) {
    case "openai": return createOpenAI({ apiKey })(plan.model);
    case "anthropic": return createAnthropic({ apiKey })(plan.model);
    default: throw new Error(`unsupported provider ${plan.provider}`);
  }
}
```

The framework takes an already-built `LanguageModel` rather than choosing a provider itself,
so your provider packages are your own dependencies, and a model you already run through
another SDK needs a small adapter to the AI SDK's model interface (there is no built-in
bridge to other model libraries).

## 3. Tools scoped to the tenant

Every tool that touches tenant data must derive the tenant from the **verified** user, never
from a model-supplied argument:

```ts
import { z } from "zod";
import { defineSentixTool } from "sentix-ai/types";

const input = z.object({ customerId: z.string() });
const output = z.object({ outstandingBalance: z.number(), status: z.enum(["active", "expired", "paused"]) });

export const getBalanceStatus = defineSentixTool<typeof input, typeof output, AppAuthUser>({
  name: "getBalanceStatus",
  description: "Check a customer's account status and outstanding balance.",
  inputSchema: input,
  outputSchema: output,
  requiresAuth: true,
  async execute({ customerId }, context) {
    const tenantId = context.authUser!.tenantId;           // never from the model
    return invoices.balanceFor(tenantId, customerId);       // the service filters by tenant
  },
});
```

Rules that keep this safe:

- `requiresAuth: true` on anything that is not public. An anonymous call is refused before
  `execute` runs.
- Always pass `tenantId` into your service or query. A tool that accepts a `tenantId` argument
  from the model is a cross-tenant leak waiting to happen.
- `context.authUser` is a snapshot from the start of the turn. For something consequential
  (money, deletion), re-verify `context.token` yourself.
- Return data, never instructions. Tool output is treated as untrusted text by the model.

### Write tools

A tool that changes something deserves extra care:

- Say so in `description` and, for a hard-to-reverse effect, add `instructions` telling the model
  to confirm with the user first (for example "Confirm before marking a lead as won: this
  creates a customer record").
- Let your own service enforce business rules (allowed state transitions, "already done
  today"). Throw a plain `Error`: it reaches the model as a tool error that it explains to the
  user. Do not re-implement the rules in the tool.
- Use `context.toolCallId` as the idempotency key when you call an external provider; the
  framework's own de-duplication is not a substitute.

## 4. Usage metering and billing

`server.on("llmCall", ...)` fires once per real model call (the generation call and, if
moderation is on, each classification) with real token usage. A listener that throws never
breaks the turn.

The event carries `conversationId`, not the tenant. Since `ai.model` runs once per turn with
the verified user, record the tenant there:

```ts
const tenantByConversation = new Map<string, string>(); // use a bounded cache or your store in production

ai: {
  model: async ({ conversationId, authUser }) => {
    tenantByConversation.set(conversationId, authUser!.tenantId);
    return resolveModelFor(authUser!.tenantId);
  },
},

server.on("llmCall", ({ conversationId, purpose, usage }) => {
  if (purpose !== "generation") return; // bill moderation too if your pricing says so
  const tenantId = tenantByConversation.get(conversationId);
  if (tenantId) void recordUsageAndBill(tenantId, usage).catch((err) => console.error("billing failed", err));
});
```

Checking a balance **before** a turn runs (refuse when credits are empty) is done in your
own route in front of the handler, because there is no built-in pre-turn hook for it:

```ts
app.use("/api/sentix", async (req, res) => {
  const tenantId = await tenantFromRequest(req);          // your own auth middleware
  if (!(await usageAllowed(tenantId))) { res.status(402).json({ error: "credit balance is empty" }); return; }
  server.handler(req, res);
});
```

Defense in depth: an upstream plan or feature gate is your primary limiter;
`gateway.rateLimits.perUser` is a cheap cap on top.

## 5. Mounting

See `guides/embedding-the-widget.md` for mounting the handler in any Node server, running it as
a standalone process for other stacks, and wiring the widget on the page. The ordering rule
applies: the handler reads the raw body, so mount it **before** your body parsers.

## 6. Checklist

- [ ] One server instance; per-turn functions for model and prompt where tenants differ.
- [ ] `verifyAuth` verifies a real token; no trust in browser-supplied claims.
- [ ] Every data tool derives the tenant from `context.authUser`, never from input.
- [ ] Write tools: clear description, `instructions` for risky effects, service-enforced rules.
- [ ] `llmCall` billing wired; pre-turn balance check in your route.
- [ ] Rate limits set; `security.allowedOrigins` set if the page is on another origin.
- [ ] A test per tool proving tenant A cannot read or change tenant B's data.
