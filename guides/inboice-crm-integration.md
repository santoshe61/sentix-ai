# Wiring the widget into Inboice CRM's self-service portal

Feasibility + a worked implementation plan for embedding this framework into
`/Volumes/www/learning/crm` as a real deployment — the customer-facing half of the design doc's
two reference deployments (`# Use cases`). Scope, per the decision that produced this doc: the
**self-service portal only** (`apps/self-service`, backed by `apps/backend`) — a customer-facing
widget that can raise a service ticket or register a warranty through the same schema-driven
dynamic-form UI the design doc's `# Intro` describes. Staff/internal tooling (assigning a
technician, logging a call) is out of scope for this pass — see `## Out of scope this pass` for
why and what a follow-up would need.

**Nothing in this doc has been applied to the CRM repo.** It's grounded in a read-only survey of
`/Volumes/www/learning/crm/apps/backend` and `/Volumes/www/learning/crm/apps/self-service` (2026-09-02) —
every function/file/model name below was confirmed to exist at that path, not guessed. A few
specifics the survey couldn't fully trace are called out explicitly as **confirm before
implementing** — resolve those first, in the CRM repo itself, before writing real code from this
plan.

## 1. Feasibility summary

Clean fit, no real blockers:

- **No existing AI/LLM dependency anywhere in the CRM monorepo** (confirmed by grepping every
  `package.json` for `openai`/`anthropic`/`@ai-sdk`/`langchain` — zero matches). This framework
  would be the first LLM integration in this codebase, so there's no competing assistant to
  reconcile with (contrast `guides/zymm-integration.md`, where there is one).
- **Backend is plain Express 4 + Mongoose**, no framework-level obstacle to mounting one more
  `http.RequestListener` — `createConsenti(...)` (a separate, already-external module) is mounted
  into this exact `app.ts` today, so "mount a third-party request handler into this Express app"
  is an established pattern here, not a new one.
- **Auth is an opaque Redis-backed session token**, not JWT — `getSession(token)` in
  `#api/utils/sessionStore.ts` is a ready-made `verifyAuth` body; no token-decoding logic to
  write.
- **The self-service frontend has no existing chat widget** (the *legacy* Vue app does — see
  `## Note: a legacy chat widget already exists, elsewhere` below — but the target React app,
  `apps/self-service`, has nothing to remove or collide with).
- **The gap:** the exact backend contract for "register a warranty" wasn't located by the survey
  — the backend survey covered tickets/calls/spares/centers/customers/dealers/jobs in depth but
  didn't trace a dedicated warranty-registration endpoint, and the frontend survey only confirmed
  that a `warranty register/enquiry` *route* exists in `apps/self-service`'s router, not what it
  calls. **Confirm before implementing**: read
  `/Volumes/www/learning/crm/apps/self-service/src/router/index.tsx`'s warranty routes and follow them to
  whatever backend endpoint they call, then find/extract the equivalent pure function the same way
  `## Tool 2: registerWarranty` below assumes exists.

## 2. Architecture: one Mounted deployment, customer-facing only

```text
apps/self-service (React, Vite)          apps/backend (Express, Mongoose)
┌─────────────────────────┐              ┌──────────────────────────────────┐
│ App.tsx                 │              │ app.ts                            │
│  └ <ChatbotMount />      │  HTTPS/SSE   │  devCors                          │
│     new window.Chatbot   │─────────────▶│  createConsenti(...)   ◀ existing │
│     (chatbot.js from CDN)│              │  chatbotHandler          ◀ NEW,   │
│                          │              │    mounted BEFORE                 │
│                          │              │    express.json()/urlencoded()    │
│                          │              │  express.json/urlencoded          │
│                          │              │  securityHeaders / rateLimiter    │
│                          │              │  registerRoutes(app)   ◀ existing │
└─────────────────────────┘              └──────────────────────────────────┘
```

`createChatbotServer(...).handler` is a plain `http.RequestListener`
(`apps/api/src/server.ts` → `apps/api/src/hosting/mounted-adapter.ts`) — no router/framework
dependency of its own, by design, specifically so it can be dropped into any host server. The one
thing that matters for a correct mount: **it must run before Express's own body parsers
(`express.json()`/`express.urlencoded()`)**, because it reads the raw request body itself
(`readJsonBody`/`parseMultipart` in `mounted-adapter.ts`) — if `express.json()` already consumed
the stream, there's nothing left for it to read. `app.ts`'s own `createConsenti(...)` mount is
already positioned before `express.urlencoded`/`express.json` for exactly this reason — follow
that same ordering:

```ts
// apps/backend/app.ts — add alongside the existing createConsenti(...) mount, BEFORE
// express.urlencoded()/express.json()
import { createChatbotHandler } from "#api/services/chatbot/handler.js"; // new file, see §3

export async function createApp(): Promise<Application> {
  const app = express();
  // ...existing devCors, createConsenti(...) mount...

  const chatbotHandler = createChatbotHandler(); // built once at boot, see §3
  app.use("/api/v1/chatbot", (req, res) => chatbotHandler(req, res));

  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  // ...securityHeaders, rateLimiter, registerRoutes(app), 404...
}
```

Express strips the mount prefix from `req.url` for the duration of an `app.use(path, fn)`
middleware, so inside `chatbotHandler`, a request to `POST /api/v1/chatbot/chat` arrives as
`req.url === "/chat"` — exactly what `mounted-adapter.ts`'s own hand-matched routing
(`url.pathname === "/chat"`, `/^\/chat\/([^/]+)\/resume$/`, `/chat/rating`) expects. The widget's
`connection.apiUrl` should be set to `https://<crm-backend-host>/api/v1/chatbot` — the widget's
own transport appends `/chat`, `/chat/:turnId/resume`, `/chat/rating` itself.

Also add the chatbot backend's own origin/CSP allowance: `securityHeaders.ts`'s CSP
`connectSrc` currently lists `'self'` + `https://api.yourdomain.com` — if the widget's CDN script
or its `apiUrl` differs from that, both need adding, same as any other new external origin this
app starts talking to.

## 3. Backend: `verifyAuth`, tools, and mounting

New file, `apps/backend/services/chatbot/handler.ts`:

```ts
import { createChatbotServer } from "sentix-ai";
import { anthropic } from "@ai-sdk/anthropic"; // or whichever provider — see AiConfig.model's own
                                                 // doc comment in packages/types/src/backend-config.ts
                                                 // for why this framework takes an already-built
                                                 // LanguageModel rather than picking one itself
import { getSession } from "#api/utils/sessionStore.js";
import { createServiceTicketTool } from "./tools/create-service-ticket.js";
import { registerWarrantyTool } from "./tools/register-warranty.js";
import { checkTicketStatusTool } from "./tools/check-ticket-status.js";
import { checkPartAvailabilityTool } from "./tools/check-part-availability.js";

/**
 * Customer identity for a self-service chatbot turn — resolved from the same OTP-verified
 * `Token` the self-service React app already stores in `localStorage` after
 * `POST /auth/ss/otp/verify` (see apps/self-service/src/components/business/MobileOtp.tsx).
 *
 * CONFIRM BEFORE RELYING ON THIS: the survey did not trace whether `/auth/ss/otp/verify` calls
 * `createSession(customer)` (the same Redis session `getSession` below expects) or issues a
 * separate kind of token. If it's the former, this is correct as written. If it's a distinct
 * mechanism, swap `getSession` for whatever that OTP-verify controller's own token-resolution
 * function is — the shape of `verifyAuth` below (token in, `SelfServiceAuthUser | null` out)
 * stays the same either way.
 */
export interface SelfServiceAuthUser {
  customerId: string;
  mobile: string;
  name?: string;
}

export function createChatbotHandler() {
  const server = createChatbotServer<SelfServiceAuthUser>({
    tools: [createServiceTicketTool, registerWarrantyTool, checkTicketStatusTool, checkPartAvailabilityTool],

    verifyAuth: async (token) => {
      if (typeof token !== "string" || !token) return null;
      const session = await getSession(token);
      if (!session) return null;
      // getSession returns { userId, name } — userId here is the self-service customer's id,
      // not a staff User._id (confirm this is actually true for OTP-issued sessions, per the
      // caveat above, before trusting it for anything consequential).
      return { customerId: session.userId, mobile: "", name: session.name };
    },

    systemPrompt: [
      "You are the Inboice support assistant for {{brandName}} (fill in per-tenant branding —",
      "see apps/self-service's own per-client /config, and consider threading it through here",
      "the same way, rather than a hardcoded string, since this backend already serves multiple",
      "clients via CLIENT_ID).",
      "You can raise a service ticket, register a product's warranty, check an existing ticket's",
      "status, or check whether a spare part is in stock at a service center.",
      "Never invent a ticket number, warranty status, or stock count — always call the matching",
      "tool. If the customer hasn't verified their mobile number yet, ask them to do so before",
      "creating a ticket or registering a warranty (both require it).",
    ].join(" "),

    ai: { model: anthropic("claude-sonnet-4-5"), temperature: 0.3 },

    security: {
      allowedOrigins: ["https://<self-service-portal-domain>"], // fail-closed in prod if unset — see packages/types/src/security.ts
    },

    gateway: {
      rateLimits: {
        perIp: { limit: 30, windowSeconds: 60 }, // this endpoint is reachable by anyone who loads the self-service page, unauthenticated
      },
    },

    guardrails: {
      moderation: { categories: { violence: "moderate", hate: "strict", self_harm: "strict", sexual: "strict", harassment: "moderate" } },
    },
  });

  return server.handler;
}
```

### Tool 1: `createServiceTicket`

`services/ticket/controller.ts`'s `ssPost(req, res)` already implements exactly this — the
*unauthenticated, self-service-safe* ticket-creation path (dedupe check, warranty-type
resolution from `Customer_Product.Expiry_Time`, ticket-number generation, `withTransaction`,
`sendTicketCommunication`) — but it's a `(req, res)` Express handler, not a callable function, so
it can't be called directly from a tool's `execute()` without fabricating a fake `req`/`res`.

**Do this as a small refactor first, not a duplicate reimplementation**: extract `ssPost`'s core
logic into a new pure function in `services/ticket/service.ts` (a new file — `ticket/controller.ts`
currently has no sibling `service.ts`), e.g. `createTicketForCustomer(input: {
customerId: string; productId: string; type: string; detail: string }): Promise<ITicket>`, and have
`ssPost` itself call that function too. One source of truth for ticket-creation business logic,
used by both the existing HTTP endpoint and the new tool — not two copies that can drift.

```ts
// apps/backend/services/chatbot/tools/create-service-ticket.ts
import { z } from "zod";
import { defineTool } from "sentix-ai/types";
import type { ToolExecutionContext } from "sentix-ai/types";
import { createTicketForCustomer } from "#api/services/ticket/service.js"; // the extracted function, see above
import type { SelfServiceAuthUser } from "../handler.js";

const createServiceTicketInputSchema = z.object({
  productId: z.string().describe("The Customer_Product._id for the product needing service — resolve this from the customer's product list, never ask them to type an id"),
  detail: z.string().min(10).describe("What's wrong, in the customer's own words"),
});

const createServiceTicketOutputSchema = z.object({
  ticketNumber: z.string(),
  type: z.string().describe("In Warranty / Out of Warranty / Demo-Installation / Return-Refund / Paid Service / AMC Service"),
});

export const createServiceTicketTool = defineTool<typeof createServiceTicketInputSchema, typeof createServiceTicketOutputSchema, SelfServiceAuthUser>({
  name: "createServiceTicket",
  description: "Raise a new appliance service/repair ticket for the authenticated customer's product.",
  inputSchema: createServiceTicketInputSchema,
  outputSchema: createServiceTicketOutputSchema,
  requiresAuth: true, // only satisfiable once verifyAuth resolves a customer — see handler.ts

  async execute(input, context: ToolExecutionContext<SelfServiceAuthUser>) {
    // authUser is a per-turn snapshot, not a live fact (packages/types/src/tool.ts) — re-verify
    // nothing extra is needed here since ticket creation itself is the consequential action and
    // context.authUser.customerId came from this same turn's verifyAuth call.
    const ticket = await createTicketForCustomer({
      customerId: context.authUser!.customerId,
      productId: input.productId,
      type: "", // resolved inside createTicketForCustomer from Customer_Product.Expiry_Time, same as ssPost does
      detail: input.detail,
    });
    return { ticketNumber: ticket._id, type: ticket.Type };
  },
});
```

### Tool 2: `registerWarranty`

**Confirm before implementing** (see `## 1. Feasibility summary`): the survey didn't locate the
backend contract this should call. Once found, the shape should follow the same pattern as
`createServiceTicket` above — extract a pure function (if one doesn't already exist as one), wrap
it in `defineTool`. A plausible shape, based on `Customer.Products[]`/`Customer_Product` (seen in
`services/customer/model.ts`/`RefProductSchema`) — **adjust once the real controller is found**:

```ts
const registerWarrantyInputSchema = z.object({
  productSerialNumber: z.string().describe("The product's serial number, printed on the unit/box"),
  purchaseDate: z.string().describe("ISO date (YYYY-MM-DD) — from the customer's invoice/receipt"),
  // + whatever else the real registration form (apps/self-service's "warranty register" route)
  //   actually collects — dealer/invoice reference, product model, etc.
});
```

### Tool 3: `checkTicketStatus` (read-only)

Not one of the five example tool names in the design doc's `# Use cases` — that list has
`getInvoiceStatus`, but the survey found **no dedicated invoice entity for a repair job** (the
closest data is `Ticket.Feedback.Payout`/`Feedback.Status`, which is the *technician's payout*,
not something a customer would ask about). `checkTicketStatus` is what a self-service customer
actually needs, and the data already exists on `Ticket` (`Current_Status`, driven by
`appData.ticketStatus`). Swap in `getInvoiceStatus` instead only if the CRM team confirms there's
a real customer-facing invoice/billing status to surface.

```ts
const checkTicketStatusInputSchema = z.object({
  ticketNumber: z.string().describe("The ticket number, e.g. as given back by createServiceTicket"),
});
const checkTicketStatusOutputSchema = z.object({ status: z.string(), lastUpdated: z.string() });

export const checkTicketStatusTool = defineTool<typeof checkTicketStatusInputSchema, typeof checkTicketStatusOutputSchema, SelfServiceAuthUser>({
  name: "checkTicketStatus",
  description: "Look up the current status of one of the authenticated customer's own service tickets.",
  inputSchema: checkTicketStatusInputSchema,
  outputSchema: checkTicketStatusOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    const ticket = await TicketModel.findOne({ _id: input.ticketNumber, "Customer._id": context.authUser!.customerId });
    if (!ticket) throw new Error("Ticket not found for this customer"); // becomes a normal tool_result error, narrated conversationally per the design doc's Auth section
    return { status: ticket.Current_Status, lastUpdated: ticket.updatedAt?.toISOString() ?? "" };
  },
});
```

Scoping the query by `"Customer._id": context.authUser!.customerId` (not just `_id: ticketNumber`
alone) matters — otherwise any authenticated customer could look up any other customer's ticket
by guessing/enumerating ticket numbers.

### Tool 4: `checkPartAvailability` (read-only, no auth needed)

```ts
const checkPartAvailabilityInputSchema = z.object({
  spareId: z.string().describe("The Spare._id / part id"),
  centerId: z.string().describe("The service Center._id to check stock at — resolve from the customer's location/product, don't ask them to type a raw id"),
});
const checkPartAvailabilityOutputSchema = z.object({ inStock: z.boolean(), quantity: z.number() });

export const checkPartAvailabilityTool = defineTool({
  name: "checkPartAvailability",
  description: "Check whether a spare part is currently in stock at a given service center.",
  inputSchema: checkPartAvailabilityInputSchema,
  outputSchema: checkPartAvailabilityOutputSchema,
  requiresAuth: false, // no personal data — safe to answer before the customer verifies their mobile
  async execute(input) {
    const stock = await SpareStockModel.findOne({ "Spare._id": input.spareId, "Center._id": input.centerId });
    return { inStock: (stock?.Stock ?? 0) > 0, quantity: stock?.Stock ?? 0 };
  },
});
```

## 4. Frontend: mounting the widget in `apps/self-service`

New component, `apps/self-service/src/components/ChatbotMount.tsx`, rendered once inside
`AppInner` in `App.tsx` alongside the existing always-mounted `CookieBanner`/`Toast`/
`ThemeSwitcher`:

```tsx
// apps/self-service/src/components/ChatbotMount.tsx
import { useEffect, useRef } from "react";
import { useCustomer } from "../hooks/useCustomer";

declare global {
  interface Window {
    Chatbot: new (config: unknown) => {
      init(): void;
      setAuth(token: unknown): void;
      destroy(): void;
    };
  }
}

const CHATBOT_SCRIPT_URL = "https://cdn.jsdelivr.net/npm/sentix-ai@1.0.0/dist/chatbot.min.js"; // version-pinned, per the design doc's supply-chain section — add integrity="sha384-..." once a release publishes one

function loadChatbotScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (window.Chatbot) { resolve(); return; }
    const s = document.createElement("script");
    s.src = CHATBOT_SCRIPT_URL;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Failed to load chatbot.js"));
    document.head.appendChild(s);
  });
}

export function ChatbotMount() {
  const { customer } = useCustomer();
  const instanceRef = useRef<InstanceType<Window["Chatbot"]> | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadChatbotScript().then(() => {
      if (cancelled) return;
      const primary = getComputedStyle(document.documentElement).getPropertyValue("--ss-primary").trim() || "#2563eb";
      const font = getComputedStyle(document.documentElement).getPropertyValue("--ss-font-body").trim() || "'Inter', system-ui, sans-serif";

      const chatbot = new window.Chatbot({
        identity: { name: "Support" }, // pull the real per-tenant name from the same /config fetch main.tsx already does, instead of hardcoding
        connection: { apiUrl: import.meta.env.VITE_CHATBOT_API_URL },
        appearance: { primaryColor: primary, position: "bottom-right", mode: "floating" },
        features: { attachments: { enabled: true, accept: "image", multiple: true, maxSizeMB: 10 } }, // photos of the fault — useful context for createServiceTicket
      });
      chatbot.init();
      instanceRef.current = chatbot;
    });
    return () => {
      cancelled = true;
      instanceRef.current?.destroy();
    };
  }, []); // mount once; theme/font read fresh at mount time — re-read on theme change too if a client can switch theme mid-session, see plugins/theme.ts's own notifyThemeRouteChange hook

  useEffect(() => {
    // Passive auth flow (the design doc's # Authentication): re-push whenever the
    // OTP-verified Token or customer identity changes — useCustomer()'s pub-sub already
    // re-renders this component on login/logout.
    const token = localStorage.getItem("Token");
    instanceRef.current?.setAuth(token ? { token, mobile: customer?.Mobile, name: customer?.Name } : null);
  }, [customer]);

  return null;
}
```

Mount point, `apps/self-service/src/App.tsx`:

```tsx
// inside AppInner, alongside the existing always-mounted widgets
<CookieBanner />
<Toast />
<ThemeSwitcher />
<ChatbotMount />   {/* NEW */}
```

Reading `--ss-primary`/`--ss-font-body` off `document.documentElement` at mount time (rather than
hardcoding a color) matters here specifically because this portal is white-label multi-tenant —
`src/plugins/theme.ts`'s `injectTheme` sets those vars per active tenant/theme, so the widget
picks up whichever of the 18 themes (`--ss-primary: #f59e0b` for `warm`, etc.) that visitor's
tenant is actually running.

## 5. Note: a legacy chat widget already exists, elsewhere

`apps/self-service-vue-legacy` (a *sibling* app in the same monorepo, not the target of this
integration) already ships a fully custom, in-house chat widget — `src/components/Chat.vue` +
`src/plugins/chatbot.ts` — talking to a `POST /chat/ss/conversations` / `GET .../messages` /
`POST .../rate` backend contract with an anonymous `Guest_ID` identity model. This is **not** a
third-party widget to strip out and it is **not** the target of this doc — it's a separate,
already-built system in the legacy Vue rewrite's predecessor app. Two things worth flagging to
whoever owns that legacy app before this ships: (1) the new floating widget in `apps/self-service`
and the legacy one in `apps/self-service-vue-legacy` could show up side-by-side if both apps are
ever served from the same domain/session, and (2) if that `/chat/ss/*` backend contract is still
receiving real customer traffic, decide explicitly whether it keeps running independently or gets
retired once the new widget covers the same ground — not something this doc can decide unilaterally.

## 6. Out of scope this pass

Per the scoping decision, this pass is customer-facing/self-service only. Two of the five example
tool names in the design doc's `# Use cases` are staff-facing and deliberately not built
here:

- **`assignServicePartner`** — the closest existing logic is a branch inside
  `services/ticket/controller.ts`'s `patch(req, res)` (a large multi-purpose handler also covering
  reopen/tag-approval/SN-reset), gated by staff auth (`req.auth`), not `req.ssAuth`. A tool for
  this would belong in a *separate* chatbot deployment aimed at CRM staff (mounted into
  `apps/frontend`, the internal admin app, with `verifyAuth` checking a real staff session +
  `getPermissions` role, not the self-service customer flow this doc covers).
- **`logCallInteraction`** — `services/call/controller.ts` has both an `ssPost` (self-service-safe)
  and staff-only `initiate`/`submit` variants; the self-service one exists but logging *a call
  interaction* is inherently an ops/staff action (recording that *staff* called *the customer*),
  not something the customer-facing widget would trigger on itself. Also deferred to a
  staff-facing follow-up.

## 7. Implementation checklist for whoever picks this up

1. Confirm the warranty-registration backend contract (`## Tool 2`) and the OTP-session/`getSession`
   compatibility (`## 3`'s `SelfServiceAuthUser` caveat) — both are "confirm before implementing"
   items above, not yet verified.
2. Extract `createTicketForCustomer` out of `ssPost` (`services/ticket/service.ts`, new file);
   repeat the same extraction for warranty registration once its controller is found.
3. Add `apps/backend/services/chatbot/` (`handler.ts` + `tools/*.ts`) per `## 3`.
4. Mount `chatbotHandler` in `app.ts` before `express.urlencoded`/`express.json`, per `## 2`.
5. Add the chatbot backend's LLM provider key + `VITE_CHATBOT_API_URL` to
   `/Volumes/www/learning/crm/.env.local` (dev) and the real deployment's env, following the existing
   `GOOGLE_API_KEY`/`TURNSTILE_SECRET_KEY` pattern in `.env`/`.env.local`.
6. Add `apps/self-service/src/components/ChatbotMount.tsx` and mount it in `App.tsx`, per `## 4`.
7. Update `securityHeaders.ts`'s CSP `connectSrc` (and the widget CDN script's own origin, if
   served from a CDN with a CSP `script-src` allowlist) for the new backend origin.
8. Manually verify end-to-end against a dev CRM instance: open the self-service portal, verify
   mobile via OTP, ask the widget to raise a ticket, confirm a real `Ticket` document is created
   and `sendTicketCommunication` still fires exactly as it does via the existing form-based flow.
