# Replacing "Ask Zymmi" with the chatbot framework

Feasibility + a worked implementation plan for replacing Zymm's existing "Ask Zymmi" AI feature
(`/Volumes/www/learning/zymm.in`) with a deployment of this framework — the gym-owner-facing half of
the design doc's two reference deployments. Scope, per the decision that produced this
doc: **replace Ask Zymmi**, including its metered/BYO-key billing, with the new write-capable
tools (`checkInMember`, `bookTrialVisit`, `updateLeadStage`, `getDuesStatus`) added alongside the
read-only capabilities it already has, for `Persona.GYM_OWNER` in `apps/dashboard`.

**Nothing in this doc has been applied to the Zymm repo.** It's grounded in a read-only survey of
`/Volumes/www/learning/zymm.in/apps/api` and `/Volumes/www/learning/zymm.in/apps/dashboard` (2026-09-02).
Read `## 2` before writing any code from this plan — this is not a drop-in swap, and glossing
over the real remaining mismatch there will produce something that looks like it works and
silently breaks billing.

## 1. What exists today, and why "replace" is bigger than it sounds

`src/modules/ask-zymm/` is a **live, working, paid feature**, not a stub:

- `POST /api/v1/ask-zymm` → `authenticate` → `authorize(ADMIN, GYM_OWNER)` →
  `requireFeature('AI_FEATURES')` (tier-gated) → `askZymm(gymId, question)`.
- `askZymm` is a two-call pattern: call 1 asks the LLM to pick one tool name from a fixed enum via
  structured output (Zod schema, the model never sees the DB); call 2 feeds that tool's real JSON
  result back to the LLM to synthesize a plain-English answer. `ask-zymm.tools.ts`'s `runTool` is
  a switch statement dispatching to existing repository functions
  (`DashboardRepository.gymOwnerStats`, `GymService.getAtRiskMembers`,
  `EnquiryRepository.pipelineSummary`, `PaymentRepository.findRecoveryQueue`, ...) — **read-only by
  design**, per that module's own comment.
- Billing is real and metered: `src/lib/ai-billing.ts`'s `checkAiUsageAllowed(gymId)` /
  `resolveLlmCredentials(gymId)` / `recordUsageAndBill(gymId, usage)`, supporting two modes per
  gym — `PLATFORM_METERED` (credit balance) and `BYO_KEY` (the gym's own provider API key,
  encrypted at rest via `src/lib/crypto.ts`). The dashboard page (`AskZymmPage.tsx`) blocks input
  with "Your AI credit balance is empty" when it's out, and links to Settings → AI billing.
- The whole thing sits under a bigger paid product line: "Zymmi" also covers `Zymmi Trainer`/
  `Zymmi Nutritionist` (member-facing) and an admin-side plans/subscriptions/commissions system
  (`AdminZymmiPlansPage` etc.) — Ask Zymmi is one paid surface among several sharing this billing
  infrastructure, not a standalone toy.
- Model access goes through **LangChain** exclusively (`@langchain/anthropic`, `@langchain/openai`,
  `@langchain/google-genai`, `@langchain/groq`) via `buildGymLLM(provider, apiKey, model)` in
  `src/lib/gym-ai-llm.ts` — there is no Vercel AI SDK dependency anywhere in this repo today.

None of this is a reason not to do the replacement — it's the reason the plan below spends real
space on how billing and per-gym model selection carry over, instead of waving at them.

## 2. The real architectural mismatch — and two that no longer are

**2026-09-02 update:** the framework gained per-turn multi-tenant resolution and a usage-tracking
event surface directly in response to the two mismatches this section originally described as
workarounds (the design doc → "## Multi-tenant resolution & usage/tool observability",
`changelog/2026-09-02-v12.md`). What were "Mismatch 2" and "Mismatch 3" below are now built-in —
no per-gym server cache, no `LanguageModel`-wrapping proxy needed. Only the
LangChain-vs-Vercel-AI-SDK gap remains a real cost. `## 3`'s architecture and code sample below
reflect the current, simpler shape; this section keeps each mismatch's reasoning for why, not the
old workarounds.

### Mismatch 1: this framework wants a Vercel AI SDK `LanguageModel`; Zymm has LangChain everywhere

`AiConfig.model` (`packages/types/src/backend-config.ts`) is typed as `LanguageModel` from the
`ai` package (Vercel AI SDK) — a deliberate choice (the design doc's locked decisions:
"Agent SDK: Vercel AI SDK... gives streaming + tool-calling primitives for free"). Zymm's
`buildGymLLM` returns a **LangChain** `BaseChatModel`. These are not interchangeable — there is no
adapter shipped by either project between the two.

**What this actually costs**: adding the Vercel AI SDK's provider packages
(`@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`, `@ai-sdk/groq` — one per
`AiProvider` value Zymm already supports) to `apps/api/package.json`, and writing a
`buildVercelModel(provider, apiKey, model)` factory that mirrors `buildGymLLM`'s own shape/switch
but returns a Vercel `LanguageModel` instead. This is genuinely new dependency surface for the
Zymm repo, not a config change — call this out explicitly when scoping the work; it's the
single biggest line item in "replace Ask Zymmi" that isn't obvious from a feature-parity read of
the two systems.

The existing LangChain packages don't need to be removed in the same pass — `Zymmi Trainer`/
`Zymmi Nutritionist` may still depend on them; check before touching `package.json` beyond adding.

### Mismatch 2 (resolved): a different model per gym

`AiConfig.model` now also accepts a function, resolved once per turn right after `verifyAuth` —
`TurnResolutionContext` carries the resolved `authUser` (`packages/types/src/
turn-resolution-context.ts`). One `createChatbotServer()` instance, not a per-gym cache:

```ts
ai: {
  model: async ({ authUser }: TurnResolutionContext<ZymmAuthUser>) => {
    const credentials = await resolveLlmCredentials(authUser!.gymId);
    return buildVercelModel(credentials.provider, credentials.apiKey, credentials.model);
  },
},
```

`BYO_KEY` gyms resolve their own provider/key exactly as `askZymm` does today; platform-metered
gyms resolve the platform's shared credentials — same function, same call, the branching already
lives inside `resolveLlmCredentials` itself. No cache invalidation to think about on a key
rotation either, since nothing is cached — every turn resolves fresh.

`systemPrompt` can do the same, for a per-gym greeting/tone, if that's ever wanted:
`systemPrompt: ({ authUser }) => \`You are Ask Zymmi for ${authUser!.gymId}...\``. Plain-string
`systemPrompt` (module-wide, no need to vary per gym) is equally fine and simpler — Zymm's actual
prompt doesn't obviously need to vary per gym today, so start with the plain string and only move
to the function form if a real need for per-gym prompt text shows up.

### Mismatch 3 (resolved): a per-turn token-usage hook to feed `recordUsageAndBill`

`ServerEventMap` now includes `llmCall`, firing once per real LLM call a turn makes (the main
generation call, `purpose: "generation"`, and one per moderation classification if that's on)
with real, already-computed token usage and duration — no `LanguageModel`-wrapping needed:

```ts
server.on("llmCall", ({ conversationId, purpose, usage }) => {
  if (purpose !== "generation") return; // bill the real generation call, not the moderation classifier's own token spend, unless Zymm's billing model wants both — a product call, not a technical one
  const gymId = gymIdByConversation.get(conversationId); // however this deployment tracks conversationId -> gymId, e.g. from verifyAuth's own resolution
  void recordUsageAndBill(gymId, usage).catch((err) => console.error("[chatbot] recordUsageAndBill failed", err));
});
```

A listener that throws can never break the turn it's observing — `ServerEventBus.emit` catches
and logs a listener's own exception rather than propagating it (found as a real bug while
building this feature: an unguarded exception here would have been misread by
`moderateContent`'s own fail-open `catch` as "the classifier call itself failed," silently
disabling moderation).

`checkAiUsageAllowed(gymId)` still needs checking *before* a turn runs (today's `askZymm` checks
it up front, synchronously) — there's still no built-in pre-turn hook for this in
`ChatbotServerConfig`, so it stays a `chatbotRouter`-level check (`## 3` below), same as before.

## 3. Architecture: one Mounted deployment, billing wired via `on("llmCall", ...)`

```text
apps/dashboard (React, Vite)              apps/api (Express, Mongoose)
┌───────────────────────────┐             ┌────────────────────────────────────────┐
│ AppLayout.tsx              │             │ app.ts                                  │
│  {isOwner && !IS_EMBEDDED  │  HTTPS/SSE  │  helmet/compression/cors                │
│   && <ChatbotWidget/>}     │────────────▶│  raw-body webhook routes (before json)  │
│   window.Chatbot           │             │  chatbotRouter  ◀ NEW, before           │
│                             │             │    express.json()/urlencoded()          │
│                             │             │  express.json/urlencoded                │
│                             │             │  router (/api/v1, incl. ask-zymm route  │
│                             │             │   repointed at chatbotRouter — see §5)  │
└───────────────────────────┘             └────────────────────────────────────────┘
```

New file, `apps/api/src/modules/ask-zymm-v2/chatbot-handler.ts` (name it whatever the team
prefers — `ask-zymm-v2` here only to distinguish it from the module it replaces during the
migration):

```ts
import { createChatbotServer } from "sentix-ai";
import type { TurnResolutionContext } from "sentix-ai/types";
import { authenticate } from "../../middleware/auth.middleware.js";
import { authorize } from "../../middleware/rbac.middleware.js";
import { requireFeature } from "../../middleware/entitlement.middleware.js";
import { checkAiUsageAllowed, resolveLlmCredentials, recordUsageAndBill } from "../../lib/ai-billing.js";
import { buildVercelModel } from "../../lib/gym-ai-vercel-model.js"; // new, mirrors gym-ai-llm.ts — see Mismatch 1
import { Persona } from "@zymm/types";
import { getDuesStatusTool } from "./tools/get-dues-status.js";
import { checkInMemberTool } from "./tools/check-in-member.js";
import { bookTrialVisitTool } from "./tools/book-trial-visit.js";
import { updateLeadStageTool } from "./tools/update-lead-stage.js";
import { gymOwnerStatsTool, atRiskMembersTool, pipelineSummaryTool, recoveryQueueTool } from "./tools/read-only.js"; // ask-zymm.tools.ts's runTool switch, converted to individual defineTool calls — see §4

export interface ZymmAuthUser {
  gymId: string;
  role: Persona;
  userId: string;
}

// One instance, built once at boot — not one per gym. Both the model (Mismatch 2) and billing
// (Mismatch 3) vary per gym through per-turn resolution instead of a per-gym cache.
const chatbotServer = createChatbotServer<ZymmAuthUser>({
  tools: [
    getDuesStatusTool, checkInMemberTool, bookTrialVisitTool, updateLeadStageTool,
    gymOwnerStatsTool, atRiskMembersTool, pipelineSummaryTool, recoveryQueueTool,
  ],
  verifyAuth: async (token) => {
    // token is whatever the widget's setAuth() was called with — see §5's frontend section for
    // what apps/dashboard actually passes. Re-verify the JWT here rather than trusting the
    // client's claim, same as `authenticate` middleware already does for every other route.
    const payload = await verifyZymmJwt(token); // wraps the same jwt.verify(..., env.JWT_ACCESS_SECRET) authenticate uses
    if (!payload) return null;
    return { gymId: payload.gym_id!, role: payload.role, userId: payload.sub };
  },
  systemPrompt: "You are Ask Zymmi, the gym-owner assistant for this gym. Never invent dues, attendance, or lead-pipeline numbers — always call the matching tool.",
  ai: {
    model: async ({ authUser }: TurnResolutionContext<ZymmAuthUser>) => {
      const credentials = await resolveLlmCredentials(authUser!.gymId); // requiresAuth on every tool + verifyAuth above guarantee authUser is set by the time a turn reaches here
      return buildVercelModel(credentials.provider, credentials.apiKey, credentials.model);
    },
  },
  gateway: { rateLimits: { perUser: { limit: 20, windowSeconds: 60 } } }, // AI_FEATURES is already tier-gated upstream; this is defense in depth, not the primary limiter
});

// gymId isn't on llmCall's own payload (it's channel-agnostic, keyed by conversationId/turnId
// only) — this deployment's own lookup from conversationId, populated wherever verifyAuth (or
// the route handler below) first learns which gym a conversation belongs to.
chatbotServer.on("llmCall", ({ conversationId, purpose, usage }) => {
  if (purpose !== "generation") return; // bill the real generation call; billing the moderation classifier's own spend too is a product call, not made here
  const gymId = gymIdByConversation.get(conversationId);
  if (gymId) void recordUsageAndBill(gymId, usage).catch((err) => console.error("[chatbot] recordUsageAndBill failed", err));
});

// Express route: authenticate -> authorize(GYM_OWNER, ADMIN) -> requireFeature('AI_FEATURES') ->
// checkAiUsageAllowed(gymId) -> delegate to chatbotServer.handler, same "mount before body
// parsers" requirement as mounted-adapter.ts always has (see guides/inboice-crm-integration.md
// §2 for the general explanation — identical here).
export async function chatbotRouter(req, res, next) {
  // ... authenticate/authorize/requireFeature middleware chain, matching ask-zymm.routes.ts's
  //     existing chain exactly, then:
  const gymId = req.user.gym_id!;
  const allowed = await checkAiUsageAllowed(gymId);
  if (!allowed) { res.status(402).json({ error: "AI credit balance is empty" }); return; }
  gymIdByConversation.set(req.body.conversationId, gymId); // or wherever this deployment resolves conversationId from — see §5
  chatbotServer.handler(req, res);
}
```

Mount this **before** `express.json()`, at whatever path replaces `/api/v1/ask-zymm` (see
`## 5. Migration path` for whether that's a literal replacement or a parallel route during
rollout) — `src/app.ts`'s existing raw-body webhook routes (mounted before `express.json()` for
signature verification) are the established precedent for "this route needs the unparsed body,"
same reasoning as the CRM guide's `createConsenti` precedent.

## 4. New tools: write-capable, one function per existing service call

`ask-zymm.tools.ts`'s `runTool` switch (one generic "ask" tool, LLM picks a name via structured
output) becomes several individual `defineTool` calls — a better fit for this framework's actual
multi-tool agent loop (the model picks which tool(s) to call natively, no hand-rolled two-step
dispatch needed) and it's what lets read-only and write-capable tools sit in the same registry
with different `requiresAuth`/auth checks per tool, which the old single-entry-point design
couldn't express.

### `getDuesStatus` (read-only) — new; no single existing function returns this shape

```ts
// apps/api/src/modules/ask-zymm-v2/tools/get-dues-status.ts
import { z } from "zod";
import { defineTool } from "sentix-ai/types";
import { MemberRepository } from "../../members/members.repository.js";
import { PaymentRepository } from "../../payments/payments.repository.js";
import type { ZymmAuthUser } from "../chatbot-handler.js";

const getDuesStatusInputSchema = z.object({ userId: z.string().describe("The member's user id") });
const getDuesStatusOutputSchema = z.object({
  membershipStatus: z.enum(["ACTIVE", "EXPIRED", "PAUSED", "CANCELLED"]),
  membershipEndDate: z.string().nullable(),
  outstandingDue: z.number().describe("Sum of PENDING/PARTIAL Payment.due_amount for this member"),
});

export const getDuesStatusTool = defineTool<typeof getDuesStatusInputSchema, typeof getDuesStatusOutputSchema, ZymmAuthUser>({
  name: "getDuesStatus",
  description: "Check a member's current membership status and any outstanding dues.",
  inputSchema: getDuesStatusInputSchema,
  outputSchema: getDuesStatusOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    const membership = await MemberRepository.getActiveMembership(input.userId, context.authUser!.gymId);
    const duePayments = await PaymentRepository.findAll(context.authUser!.gymId, { user_id: input.userId, status: ["PENDING", "PARTIAL"] });
    return {
      membershipStatus: membership?.status ?? "EXPIRED",
      membershipEndDate: membership?.end_date?.toISOString() ?? null,
      outstandingDue: duePayments.reduce((sum, p) => sum + (p.due_amount ?? 0), 0),
    };
  },
});
```

Confirm `PaymentRepository.findAll`'s actual filter shape (the survey saw `findAll(gymId, {
user_id })` used elsewhere but didn't confirm a multi-value `status` filter is supported —
`findRecoveryQueue(gymId)` is the closest confirmed precedent for a status-scoped query; adapt
this call to match whatever `findAll`'s real signature turns out to be).

### `checkInMember` (write) — wraps `AttendanceService.manualCheckIn`

```ts
const checkInMemberInputSchema = z.object({
  userId: z.string(),
  geoLocation: z.object({ lat: z.number(), lng: z.number() }).optional(),
});
const checkInMemberOutputSchema = z.object({ checkedInAt: z.string() });

export const checkInMemberTool = defineTool<typeof checkInMemberInputSchema, typeof checkInMemberOutputSchema, ZymmAuthUser>({
  name: "checkInMember",
  description: "Manually check in a member at the gym (front-desk use — not the member's own QR self-check-in).",
  inputSchema: checkInMemberInputSchema,
  outputSchema: checkInMemberOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    // manualCheckIn already validates active membership, blocks double check-in, and enforces
    // the daily cap of 2 — no duplicate validation needed here, per the "call the real service
    // function, don't reimplement its rules" pattern this whole doc follows.
    const attendance = await AttendanceService.manualCheckIn(context.authUser!.gymId, context.authUser!.role, {
      user_id: input.userId,
      geo_location: input.geoLocation,
    });
    return { checkedInAt: attendance.check_in_time.toISOString() };
  },
});
```

`manualCheckIn`'s own signature takes `staffGymId`/`staffRole` — confirm `context.authUser!.role`
is exactly the `Persona` value that function expects (the survey confirmed the function exists and
its rough shape, not its exact parameter validation internals).

### `bookTrialVisit` (write) — wraps `EnquiryService.bookTrial`

```ts
const bookTrialVisitInputSchema = z.object({ enquiryId: z.string(), trialDate: z.string().describe("ISO date") });
export const bookTrialVisitTool = defineTool<typeof bookTrialVisitInputSchema, z.ZodType, ZymmAuthUser>({
  name: "bookTrialVisit",
  description: "Book a trial gym visit for an existing lead/enquiry.",
  inputSchema: bookTrialVisitInputSchema,
  requiresAuth: true,
  async execute(input, context) {
    // bookTrial itself enforces the enquiry is in a trial-bookable state (NEW/CONTACTED/QUALIFIED/
    // DORMANT) — surfaces as a normal thrown error -> tool_result error -> narrated conversationally,
    // no special handling needed here.
    await EnquiryService.bookTrial(context.authUser!.gymId, input.enquiryId, new Date(input.trialDate));
    return { booked: true };
  },
});
```

### `updateLeadStage` (write) — wraps `EnquiryService.updateStatus`

```ts
const updateLeadStageInputSchema = z.object({
  enquiryId: z.string(),
  status: z.enum(["NEW", "CONTACTED", "QUALIFIED", "TRIAL_BOOKED", "TRIAL_ATTENDED", "PROPOSAL", "WON", "LOST", "DORMANT"]),
});
export const updateLeadStageTool = defineTool<typeof updateLeadStageInputSchema, z.ZodType, ZymmAuthUser>({
  name: "updateLeadStage",
  description: "Move a lead/enquiry to a new pipeline stage. Note: setting status to WON automatically converts the lead into a member.",
  inputSchema: updateLeadStageInputSchema,
  instructions: "Confirm with the gym owner before setting status to WON — this has the side effect of creating a real member record.",
  requiresAuth: true,
  async execute(input, context) {
    // updateStatus enforces EnquiryService's own ALLOWED_TRANSITIONS state machine — an
    // out-of-order transition throws, surfaces as a normal tool_result error.
    await EnquiryService.updateStatus(context.authUser!.gymId, context.authUser!.userId, input.enquiryId, input.status);
    return { updated: true };
  },
});
```

The `instructions` field matters more here than on any other tool in this doc — `updateStatus`'s
`WON` transition has a real, hard-to-reverse side effect (auto-creating a member via
`createOrLinkPendingMember`), and this is exactly the kind of thing
the design doc → `## Trust model` means by a tool needing its own prompt-level guidance
beyond the input schema's own field descriptions.

### Read-only tools (converted from `ask-zymm.tools.ts`'s `runTool` switch)

Each existing case becomes its own `defineTool` with `requiresAuth: true` and no input beyond
what the repository function itself needs (most take just `gymId`, already available from
`context.authUser!.gymId` — so these tools plausibly need an empty or near-empty `inputSchema`):
`gymOwnerStatsTool` (`DashboardRepository.gymOwnerStats`), `atRiskMembersTool`
(`GymService.getAtRiskMembers`), `pipelineSummaryTool` (`EnquiryRepository.pipelineSummary`),
`recoveryQueueTool` (`PaymentRepository.findRecoveryQueue`) — mechanical conversions, not shown in
full here; follow `create-tool`'s own skill (`skills/create-tool/SKILL.md`) for each.

## 5. Frontend: `apps/dashboard`

Mount point: `AppLayout.tsx`, alongside the existing `{isOwner && !IS_EMBEDDED &&
<SubscriptionBanner .../>}` line — same role/embedded/mimic gating:

```tsx
// apps/dashboard/src/components/layout/AppLayout.tsx
{isOwner && !IS_EMBEDDED && !IS_MIMIC && <ChatbotWidget />}
```

New file, `apps/dashboard/src/components/ChatbotWidget.tsx`, following the exact `loadRazorpay()`
pattern already established in `SettingsPage.tsx` for a self-mounting third-party script + global
`window.X`:

```tsx
import { useEffect, useRef } from "react";
import { useAuthStore } from "../store/auth.store";

declare global {
  interface Window {
    Chatbot: new (config: unknown) => { init(): void; setAuth(token: unknown): void; destroy(): void };
  }
}

function loadChatbotScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.Chatbot) { resolve(); return; }
    const s = document.createElement("script");
    s.src = import.meta.env.VITE_CHATBOT_SCRIPT_URL;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load chatbot.js"));
    document.head.appendChild(s);
  });
}

export function ChatbotWidget() {
  const token = useAuthStore((s) => s.access_token);
  const instanceRef = useRef<InstanceType<Window["Chatbot"]> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadChatbotScript().then(() => {
      if (cancelled) return;
      const chatbot = new window.Chatbot({
        identity: { name: "Ask Zymmi", description: "Your gym, answered." },
        connection: { apiUrl: import.meta.env.VITE_CHATBOT_API_URL },
        appearance: { primaryColor: "#4F46E5", position: "bottom-right", mode: "floating" }, // indigo-600, matches the existing Ask Zymmi page + Button.tsx's primary variant
      });
      chatbot.init();
      instanceRef.current = chatbot;
    });
    return () => { cancelled = true; instanceRef.current?.destroy(); };
  }, []);

  useEffect(() => {
    // Access tokens are short-lived (JWT_ACCESS_EXPIRES, default 15m) and rotate silently via
    // the shared axios client's refresh flow — this effect re-fires and re-pushes on every
    // access_token change the zustand store makes, not just once at mount.
    instanceRef.current?.setAuth(token ?? null);
  }, [token]);

  return null;
}
```

Since `useAuthStore` already persists/rehydrates and refreshes tokens, the only new behavior here
is re-pushing into the widget on change — no new auth plumbing needed on the frontend.

**Branding decision, not a technical one**: this doc assumes the new widget keeps the "Ask Zymmi"
name/identity so gym owners don't experience it as an unrelated new feature appearing next to the
one they already know. Whoever owns product/branding for Zymm should confirm that, and whether
`AskZymmPage.tsx`'s dedicated full-page UI (distinct from a floating launcher) is retired in favor
of the widget or kept as an alternate entry point into the same backend — both are reasonable,
neither is decided here.

## 6. Migration path

Given this is a **live, paid, currently-working feature**, don't cut over by deleting
`src/modules/ask-zymm/` in the same change that adds the new module:

1. Ship the new module at a **different** route (`/api/v1/ask-zymm-v2` or similar) and a
   feature-flagged widget instance, verifiable against a staging gym without affecting production
   traffic to `/api/v1/ask-zymm`.
2. Validate billing end-to-end first, before anything else — `checkAiUsageAllowed` and the
   `on("llmCall", ...)`-driven `recordUsageAndBill` calls, against both `PLATFORM_METERED` and
   `BYO_KEY` test gyms. A billing regression here is the single most costly failure mode this
   migration can produce; it's the one thing worth manually reconciling credit/usage numbers
   against the old `askZymm` path before trusting the new one.
3. Once validated, repoint `AskZymmPage.tsx` (or the new `ChatbotWidget`, per whichever branding
   decision `## 5` above lands on) at the new route, then retire the old `/api/v1/ask-zymm` route
   and `ask-zymm.service.ts`'s two-call LangChain dispatch — at that point, and not before,
   `@langchain/*` packages can be reconsidered for removal (only if nothing else in the repo, e.g.
   `Zymmi Trainer`/`Zymmi Nutritionist`, still depends on them).

## 7. Implementation checklist for whoever picks this up

1. Get an explicit product decision on the branding question in `## 5` — the one decision this
   doc deliberately leaves open (Mismatch 2/3 no longer need a product decision now that they're
   resolved via per-turn resolution instead of a per-gym cache).
2. Add `@ai-sdk/anthropic`/`@ai-sdk/openai`/`@ai-sdk/google`/`@ai-sdk/groq` to
   `apps/api/package.json`; write `buildVercelModel` mirroring `gym-ai-llm.ts`'s `buildGymLLM`.
3. Build `chatbotServer` (`## 3`) — one instance, `ai.model` as a per-turn function resolving
   `resolveLlmCredentials(authUser.gymId)`; wire `chatbotServer.on("llmCall", ...)` to
   `recordUsageAndBill`, with a `conversationId → gymId` lookup populated in `chatbotRouter`.
4. Convert `ask-zymm.tools.ts`'s `runTool` switch into individual `defineTool`s (`## 4`'s
   read-only section); add the four new write-capable tools.
5. Mount `chatbotRouter` before `express.json()`, at a new route (`## 6`, step 1) — not
   `/api/v1/ask-zymm` yet.
6. Add `ChatbotWidget.tsx` to `apps/dashboard`, feature-flagged, per `## 5`.
7. Validate billing reconciliation (`## 6`, step 2) against both billing modes on a staging gym —
   confirm `llmCall`'s reported usage matches what the provider actually billed, same
   reconciliation care as before, just against a real event payload instead of a hand-rolled
   `LanguageModel` proxy's captured values.
8. Only after that: repoint the production route/widget and retire the old module (`## 6`, step 3).
