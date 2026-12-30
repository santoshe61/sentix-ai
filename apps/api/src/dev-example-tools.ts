/**
 * Dev-only example tools: `dev-server.ts` wires these in so the widget can be exercised locally
 * against a realistic multi-tenant tool registry (read-only and write tools, all scoped to the
 * authenticated tenant). Backed by `dev-example-fixtures.ts`'s in-memory data, never imported by
 * `createSentixServer()` itself and never published: a local testing sandbox, not a reference
 * implementation.
 *
 * Every tool here follows `skills/create-tool/SKILL.md`'s template shape and sets
 * `requiresAuth: true`: the dev server's own `verifyAuth` (see that file) is the only thing that
 * makes them callable at all, as a real deployment's auth would.
 */
import { z } from "zod";
import { defineSentixTool } from "@sentix-ai/types";
import type { ToolExecutionContext } from "@sentix-ai/types";
import { customers, enquiries, recordVisit, bookDemo, updateLeadStage } from "./dev-example-fixtures.js";

/** The authenticated user for this example, resolved by
 *  `dev-server.ts`'s `verifyAuth` from whatever `chatbot.setAuth(...)` was called with. */
export interface ExampleAuthUser {
  tenantId: string;
  role: "OWNER";
  userId: string;
}

function requireTenantId(context: ToolExecutionContext<ExampleAuthUser>): string {
  // context.authUser is a per-turn snapshot, not a live fact (the design doc → "##
  // Authentication") — fine for a read/scope check like this one; a real deployment doing
  // anything genuinely consequential should still re-verify context.token directly, per that
  // same doc's warning. This dev fixture never mutates anything a stale snapshot could corrupt.
  const tenantId = context.authUser?.tenantId;
  if (!tenantId) throw new Error("No authenticated workspace — call chatbot.setAuth({ tenantId: \"tenant-1\" }) first");
  return tenantId;
}

const getBalanceStatusInputSchema = z.object({ userId: z.string().describe("The customer's user id") });
const getBalanceStatusOutputSchema = z.object({
  accountStatus: z.enum(["ACTIVE", "EXPIRED", "PAUSED", "CANCELLED"]),
  renewalDate: z.string().nullable(),
  outstandingBalance: z.number().describe("Total outstanding balance for this customer, in the workspace's currency"),
});

export const getBalanceStatusTool = defineSentixTool<typeof getBalanceStatusInputSchema, typeof getBalanceStatusOutputSchema, ExampleAuthUser>({
  name: "getBalanceStatus",
  description: "Check a customer's current account status and any outstanding balance.",
  inputSchema: getBalanceStatusInputSchema,
  outputSchema: getBalanceStatusOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    const tenantId = requireTenantId(context);
    const customer = customers.find((m) => m.tenantId === tenantId && m.userId === input.userId);
    if (!customer) throw new Error(`No customer ${input.userId} found for this workspace`);
    return {
      accountStatus: customer.accountStatus,
      renewalDate: customer.renewalDate,
      outstandingBalance: customer.outstandingBalance,
    };
  },
});

const recordVisitInputSchema = z.object({
  userId: z.string(),
  geoLocation: z.object({ lat: z.number(), lng: z.number() }).optional().describe("Not used by this dev fixture — accepted so the input shape matches a real tool"),
});
const recordVisitOutputSchema = z.object({ recordedAt: z.string() });

export const recordVisitTool = defineSentixTool<typeof recordVisitInputSchema, typeof recordVisitOutputSchema, ExampleAuthUser>({
  name: "recordVisit",
  description: "Record a visit for a customer (staff use, not a customer self-service action).",
  inputSchema: recordVisitInputSchema,
  outputSchema: recordVisitOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    // Side-effecting — a real deployment against a payment/booking provider would thread
    // context.toolCallId through as that provider's own idempotency key here (the design doc's
    // "## Execution/Security Gateway" idempotency section: framework-level
    // dedupe via toolCallId is not a substitute for this). This fixture's in-memory
    // same-day-visit guard (dev-example-fixtures.ts) is the stand-in for that discipline.
    const tenantId = requireTenantId(context);
    return recordVisit(tenantId, input.userId);
  },
});

const bookDemoInputSchema = z.object({ enquiryId: z.string(), demoDate: z.string().describe("ISO date") });
const bookDemoOutputSchema = z.object({ booked: z.boolean() });

export const bookDemoTool = defineSentixTool<typeof bookDemoInputSchema, typeof bookDemoOutputSchema, ExampleAuthUser>({
  name: "bookDemo",
  description: "Book a product demo for an existing lead/enquiry.",
  inputSchema: bookDemoInputSchema,
  outputSchema: bookDemoOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    const tenantId = requireTenantId(context);
    bookDemo(tenantId, input.enquiryId, input.demoDate);
    return { booked: true };
  },
});

const updateLeadStageInputSchema = z.object({
  enquiryId: z.string(),
  status: z.enum(["NEW", "CONTACTED", "QUALIFIED", "DEMO_BOOKED", "DEMO_HELD", "PROPOSAL", "WON", "LOST", "DORMANT"]),
});
const updateLeadStageOutputSchema = z.object({ updated: z.boolean() });

export const updateLeadStageTool = defineSentixTool<typeof updateLeadStageInputSchema, typeof updateLeadStageOutputSchema, ExampleAuthUser>({
  name: "updateLeadStage",
  description: "Move a lead/enquiry to a new pipeline stage. Note: setting status to WON automatically converts the lead into a customer in a real system.",
  inputSchema: updateLeadStageInputSchema,
  outputSchema: updateLeadStageOutputSchema,
  // Matters more here than on any other tool in this file — a WON transition has a real,
  // hard-to-reverse side effect in a real system (auto-creating a customer record). See
  // the design doc → "## Trust model" on why this belongs in `instructions`, not just the
  // input schema's own field descriptions.
  instructions: "Confirm with the owner before setting status to WON — this has the side effect of creating a real customer record.",
  requiresAuth: true,
  async execute(input, context) {
    const tenantId = requireTenantId(context);
    updateLeadStage(tenantId, input.enquiryId, input.status);
    return { updated: true };
  },
});

const emptyInputSchema = z.object({});

const accountStatsOutputSchema = z.object({
  customerCount: z.number(),
  activeCustomerCount: z.number(),
  totalOutstandingBalance: z.number(),
});

export const accountStatsTool = defineSentixTool<typeof emptyInputSchema, typeof accountStatsOutputSchema, ExampleAuthUser>({
  name: "accountStats",
  description: "Get this workspace's overall account and balances summary.",
  inputSchema: emptyInputSchema,
  outputSchema: accountStatsOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const tenantId = requireTenantId(context);
    const tenantCustomers = customers.filter((m) => m.tenantId === tenantId);
    return {
      customerCount: tenantCustomers.length,
      activeCustomerCount: tenantCustomers.filter((m) => m.accountStatus === "ACTIVE").length,
      totalOutstandingBalance: tenantCustomers.reduce((sum, m) => sum + m.outstandingBalance, 0),
    };
  },
});

const atRiskCustomersOutputSchema = z.object({
  customers: z.array(z.object({ userId: z.string(), name: z.string(), reason: z.string() })),
});

export const atRiskCustomersTool = defineSentixTool<typeof emptyInputSchema, typeof atRiskCustomersOutputSchema, ExampleAuthUser>({
  name: "atRiskCustomers",
  description: "List customers at risk of attrition — expired account or significant outstanding balance.",
  inputSchema: emptyInputSchema,
  outputSchema: atRiskCustomersOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const tenantId = requireTenantId(context);
    const atRisk = customers
      .filter((m) => m.tenantId === tenantId && (m.accountStatus === "EXPIRED" || m.outstandingBalance > 1000))
      .map((m) => ({
        userId: m.userId,
        name: m.name,
        reason: m.accountStatus === "EXPIRED" ? "account expired" : `outstanding balance of ${m.outstandingBalance}`,
      }));
    return { customers: atRisk };
  },
});

const pipelineSummaryOutputSchema = z.object({ countsByStage: z.record(z.string(), z.number()) });

export const pipelineSummaryTool = defineSentixTool<typeof emptyInputSchema, typeof pipelineSummaryOutputSchema, ExampleAuthUser>({
  name: "pipelineSummary",
  description: "Get a count of leads/enquiries at each pipeline stage for this workspace.",
  inputSchema: emptyInputSchema,
  outputSchema: pipelineSummaryOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const tenantId = requireTenantId(context);
    const countsByStage: Record<string, number> = {};
    for (const enquiry of enquiries.filter((e) => e.tenantId === tenantId)) {
      countsByStage[enquiry.status] = (countsByStage[enquiry.status] ?? 0) + 1;
    }
    return { countsByStage };
  },
});

const collectionsQueueOutputSchema = z.object({
  customers: z.array(z.object({ userId: z.string(), name: z.string(), outstandingBalance: z.number() })),
});

export const collectionsQueueTool = defineSentixTool<typeof emptyInputSchema, typeof collectionsQueueOutputSchema, ExampleAuthUser>({
  name: "collectionsQueue",
  description: "List customers with outstanding balance, ordered highest first, for payment follow-up.",
  inputSchema: emptyInputSchema,
  outputSchema: collectionsQueueOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const tenantId = requireTenantId(context);
    const queue = customers
      .filter((m) => m.tenantId === tenantId && m.outstandingBalance > 0)
      .sort((a, b) => b.outstandingBalance - a.outstandingBalance)
      .map((m) => ({ userId: m.userId, name: m.name, outstandingBalance: m.outstandingBalance }));
    return { customers: queue };
  },
});

export const exampleTools = [
  getBalanceStatusTool,
  recordVisitTool,
  bookDemoTool,
  updateLeadStageTool,
  accountStatsTool,
  atRiskCustomersTool,
  pipelineSummaryTool,
  collectionsQueueTool,
];
