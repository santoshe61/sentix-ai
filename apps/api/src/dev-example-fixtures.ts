/**
 * Dev-only, in-memory sample data for `dev-example-tools.ts`: it exists so the example tools
 * have something real to read and change when exercised through `dev-server.ts`, with no
 * database needed. Never imported by `createChatbotServer()` itself and never published (the
 * same "dev-only" boundary `dev-server.ts` draws): a testing fixture, not a reference for how
 * to store data.
 *
 * Two fake workspaces (tenants), each with its own customers and enquiries, so tenant scoping
 * (every tool in `dev-example-tools.ts` filters by `context.authUser.tenantId`) is exercisable:
 * authenticate as `{ tenantId: "tenant-1" }` or `{ tenantId: "tenant-2" }` (via
 * `chatbot.setAuth(...)`, see `dev-server.ts`'s `verifyAuth`) and confirm each workspace only
 * ever sees its own data.
 */

export type AccountStatus = "ACTIVE" | "EXPIRED" | "PAUSED" | "CANCELLED";
export type LeadStage = "NEW" | "CONTACTED" | "QUALIFIED" | "DEMO_BOOKED" | "DEMO_HELD" | "PROPOSAL" | "WON" | "LOST" | "DORMANT";

export interface FixtureCustomer {
  userId: string;
  tenantId: string;
  name: string;
  accountStatus: AccountStatus;
  renewalDate: string | null;
  outstandingBalance: number;
  lastVisitDate: string | null;
}

export interface FixtureEnquiry {
  enquiryId: string;
  tenantId: string;
  name: string;
  status: LeadStage;
}

export const FIXTURE_TENANT_IDS = ["tenant-1", "tenant-2"] as const;

export const customers: FixtureCustomer[] = [
  { userId: "customer-1", tenantId: "tenant-1", name: "Asha Rao", accountStatus: "ACTIVE", renewalDate: "2026-12-31", outstandingBalance: 0, lastVisitDate: "2026-09-01" },
  { userId: "customer-2", tenantId: "tenant-1", name: "Vikram Shah", accountStatus: "ACTIVE", renewalDate: "2026-10-15", outstandingBalance: 1500, lastVisitDate: "2026-08-10" },
  { userId: "customer-3", tenantId: "tenant-1", name: "Priya Nair", accountStatus: "EXPIRED", renewalDate: "2026-07-01", outstandingBalance: 3000, lastVisitDate: "2026-06-20" },
  { userId: "customer-4", tenantId: "tenant-2", name: "Karan Mehta", accountStatus: "ACTIVE", renewalDate: "2026-11-30", outstandingBalance: 0, lastVisitDate: "2026-09-02" },
  { userId: "customer-5", tenantId: "tenant-2", name: "Neha Kapoor", accountStatus: "PAUSED", renewalDate: "2026-12-01", outstandingBalance: 500, lastVisitDate: "2026-07-15" },
];

export const enquiries: FixtureEnquiry[] = [
  { enquiryId: "enquiry-1", tenantId: "tenant-1", name: "Rahul Verma", status: "NEW" },
  { enquiryId: "enquiry-2", tenantId: "tenant-1", name: "Simran Kaur", status: "QUALIFIED" },
  { enquiryId: "enquiry-3", tenantId: "tenant-1", name: "Arjun Iyer", status: "DEMO_BOOKED" },
  { enquiryId: "enquiry-4", tenantId: "tenant-2", name: "Divya Menon", status: "CONTACTED" },
];

const ALLOWED_LEAD_TRANSITIONS: Record<LeadStage, LeadStage[]> = {
  NEW: ["CONTACTED", "LOST", "DORMANT"],
  CONTACTED: ["QUALIFIED", "LOST", "DORMANT"],
  QUALIFIED: ["DEMO_BOOKED", "LOST", "DORMANT"],
  DEMO_BOOKED: ["DEMO_HELD", "LOST", "DORMANT"],
  DEMO_HELD: ["PROPOSAL", "LOST", "DORMANT"],
  PROPOSAL: ["WON", "LOST", "DORMANT"],
  WON: [],
  LOST: ["DORMANT"],
  DORMANT: ["CONTACTED"],
};

/** Records a customer visit. Blocks a non-`ACTIVE` account and a second visit on the same day,
 *  throwing a plain `Error` for either: it surfaces as a normal `tool_result` error that the
 *  model narrates, so the tool itself needs no special handling (the underlying service's own
 *  rules do the work). */
export function recordVisit(tenantId: string, userId: string): { recordedAt: string } {
  const customer = customers.find((m) => m.tenantId === tenantId && m.userId === userId);
  if (!customer) throw new Error(`No customer ${userId} found for this workspace`);
  if (customer.accountStatus !== "ACTIVE") throw new Error(`Cannot record a visit — account is ${customer.accountStatus}`);
  const now = new Date().toISOString();
  if (customer.lastVisitDate === now.slice(0, 10)) throw new Error("Visit already recorded today");
  customer.lastVisitDate = now.slice(0, 10);
  return { recordedAt: now };
}

/** Mirrors `EnquiryService.bookDemo`'s state check: only a lead not already past the
 *  demo-booking stage can have a demo booked. */
export function bookDemo(tenantId: string, enquiryId: string, demoDate: string): void {
  const enquiry = enquiries.find((e) => e.tenantId === tenantId && e.enquiryId === enquiryId);
  if (!enquiry) throw new Error(`No enquiry ${enquiryId} found for this workspace`);
  if (!["NEW", "CONTACTED", "QUALIFIED", "DORMANT"].includes(enquiry.status)) {
    throw new Error(`Cannot book a demo — lead is already at stage ${enquiry.status}`);
  }
  enquiry.status = "DEMO_BOOKED";
  void demoDate; // recorded nowhere else in this fixture — a real application would persist it
}

/** Moves a lead to a new stage, enforcing the allowed-transition table: an out-of-order move throws. */
export function updateLeadStage(tenantId: string, enquiryId: string, status: LeadStage): void {
  const enquiry = enquiries.find((e) => e.tenantId === tenantId && e.enquiryId === enquiryId);
  if (!enquiry) throw new Error(`No enquiry ${enquiryId} found for this workspace`);
  if (!ALLOWED_LEAD_TRANSITIONS[enquiry.status].includes(status)) {
    throw new Error(`Cannot move a lead from ${enquiry.status} to ${status}`);
  }
  enquiry.status = status;
}
