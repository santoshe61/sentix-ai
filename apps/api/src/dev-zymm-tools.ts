/**
 * Dev-only Zymm example tools — `dev-server.ts` wires these in so the widget can be exercised
 * against a realistic gym-owner-assistant tool registry locally, matching
 * `guides/zymm-integration.md` → "## 4. New tools" (`getDuesStatus`, `checkInMember`,
 * `bookTrialVisit`, `updateLeadStage`) plus its "## Read-only tools" section
 * (`gymOwnerStats`/`atRiskMembers`/`pipelineSummary`/`recoveryQueue`, converted from
 * `ask-zymm.tools.ts`'s `runTool` switch). Backed by `dev-zymm-fixtures.ts`'s in-memory data,
 * not a real Zymm database — never imported by `createChatbotServer()` itself, never published;
 * a local testing sandbox, not a reference implementation for the real integration (that stays
 * `guides/zymm-integration.md`'s own, unapplied-to-the-real-repo, scope).
 *
 * Every tool here follows `skills/create-tool/SKILL.md`'s own template shape and
 * `requiresAuth: true` — this dev-server's own `verifyAuth` (see that file) is the only thing
 * that makes these callable at all, matching the real deployment's own auth requirement.
 */
import { z } from "zod";
import { defineTool } from "@sentix-ai/types";
import type { ToolExecutionContext } from "@sentix-ai/types";
import { members, enquiries, checkInMember, bookTrialVisit, updateLeadStage } from "./dev-zymm-fixtures.js";

/** Matches `guides/zymm-integration.md`'s own `ZymmAuthUser` shape — resolved by
 *  `dev-server.ts`'s `verifyAuth` from whatever `chatbot.setAuth(...)` was called with. */
export interface ZymmAuthUser {
  gymId: string;
  role: "GYM_OWNER";
  userId: string;
}

function requireGymId(context: ToolExecutionContext<ZymmAuthUser>): string {
  // context.authUser is a per-turn snapshot, not a live fact (the design doc → "##
  // Authentication") — fine for a read/scope check like this one; a real deployment doing
  // anything genuinely consequential should still re-verify context.token directly, per that
  // same doc's warning. This dev fixture never mutates anything a stale snapshot could corrupt.
  const gymId = context.authUser?.gymId;
  if (!gymId) throw new Error("No authenticated gym — call chatbot.setAuth({ gymId: \"gym-1\" }) first");
  return gymId;
}

const getDuesStatusInputSchema = z.object({ userId: z.string().describe("The member's user id") });
const getDuesStatusOutputSchema = z.object({
  membershipStatus: z.enum(["ACTIVE", "EXPIRED", "PAUSED", "CANCELLED"]),
  membershipEndDate: z.string().nullable(),
  outstandingDue: z.number().describe("Total outstanding dues for this member, in the gym's local currency"),
});

export const getDuesStatusTool = defineTool<typeof getDuesStatusInputSchema, typeof getDuesStatusOutputSchema, ZymmAuthUser>({
  name: "getDuesStatus",
  description: "Check a member's current membership status and any outstanding dues.",
  inputSchema: getDuesStatusInputSchema,
  outputSchema: getDuesStatusOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    const gymId = requireGymId(context);
    const member = members.find((m) => m.gymId === gymId && m.userId === input.userId);
    if (!member) throw new Error(`No member ${input.userId} found for this gym`);
    return {
      membershipStatus: member.membershipStatus,
      membershipEndDate: member.membershipEndDate,
      outstandingDue: member.outstandingDue,
    };
  },
});

const checkInMemberInputSchema = z.object({
  userId: z.string(),
  geoLocation: z.object({ lat: z.number(), lng: z.number() }).optional().describe("Not used by this dev fixture — accepted for shape parity with the real tool"),
});
const checkInMemberOutputSchema = z.object({ checkedInAt: z.string() });

export const checkInMemberTool = defineTool<typeof checkInMemberInputSchema, typeof checkInMemberOutputSchema, ZymmAuthUser>({
  name: "checkInMember",
  description: "Manually check in a member at the gym (front-desk use — not the member's own QR self-check-in).",
  inputSchema: checkInMemberInputSchema,
  outputSchema: checkInMemberOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    // Side-effecting — a real deployment against a payment/booking provider would thread
    // context.toolCallId through as that provider's own idempotency key here (the design doc's
    // "## Execution/Security Gateway" idempotency section: framework-level
    // dedupe via toolCallId is not a substitute for this). This fixture's in-memory
    // same-day-check-in guard (dev-zymm-fixtures.ts) is the stand-in for that discipline.
    const gymId = requireGymId(context);
    return checkInMember(gymId, input.userId);
  },
});

const bookTrialVisitInputSchema = z.object({ enquiryId: z.string(), trialDate: z.string().describe("ISO date") });
const bookTrialVisitOutputSchema = z.object({ booked: z.boolean() });

export const bookTrialVisitTool = defineTool<typeof bookTrialVisitInputSchema, typeof bookTrialVisitOutputSchema, ZymmAuthUser>({
  name: "bookTrialVisit",
  description: "Book a trial gym visit for an existing lead/enquiry.",
  inputSchema: bookTrialVisitInputSchema,
  outputSchema: bookTrialVisitOutputSchema,
  requiresAuth: true,
  async execute(input, context) {
    const gymId = requireGymId(context);
    bookTrialVisit(gymId, input.enquiryId, input.trialDate);
    return { booked: true };
  },
});

const updateLeadStageInputSchema = z.object({
  enquiryId: z.string(),
  status: z.enum(["NEW", "CONTACTED", "QUALIFIED", "TRIAL_BOOKED", "TRIAL_ATTENDED", "PROPOSAL", "WON", "LOST", "DORMANT"]),
});
const updateLeadStageOutputSchema = z.object({ updated: z.boolean() });

export const updateLeadStageTool = defineTool<typeof updateLeadStageInputSchema, typeof updateLeadStageOutputSchema, ZymmAuthUser>({
  name: "updateLeadStage",
  description: "Move a lead/enquiry to a new pipeline stage. Note: setting status to WON automatically converts the lead into a member in the real system.",
  inputSchema: updateLeadStageInputSchema,
  outputSchema: updateLeadStageOutputSchema,
  // Matters more here than on any other tool in this file — a WON transition has a real,
  // hard-to-reverse side effect in the actual Zymm system (auto-creating a member record). See
  // the design doc → "## Trust model" on why this belongs in `instructions`, not just the
  // input schema's own field descriptions.
  instructions: "Confirm with the gym owner before setting status to WON — this has the side effect of creating a real member record.",
  requiresAuth: true,
  async execute(input, context) {
    const gymId = requireGymId(context);
    updateLeadStage(gymId, input.enquiryId, input.status);
    return { updated: true };
  },
});

const emptyInputSchema = z.object({});

const gymOwnerStatsOutputSchema = z.object({
  memberCount: z.number(),
  activeMemberCount: z.number(),
  totalOutstandingDue: z.number(),
});

export const gymOwnerStatsTool = defineTool<typeof emptyInputSchema, typeof gymOwnerStatsOutputSchema, ZymmAuthUser>({
  name: "gymOwnerStats",
  description: "Get this gym's overall membership and dues summary.",
  inputSchema: emptyInputSchema,
  outputSchema: gymOwnerStatsOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const gymId = requireGymId(context);
    const gymMembers = members.filter((m) => m.gymId === gymId);
    return {
      memberCount: gymMembers.length,
      activeMemberCount: gymMembers.filter((m) => m.membershipStatus === "ACTIVE").length,
      totalOutstandingDue: gymMembers.reduce((sum, m) => sum + m.outstandingDue, 0),
    };
  },
});

const atRiskMembersOutputSchema = z.object({
  members: z.array(z.object({ userId: z.string(), name: z.string(), reason: z.string() })),
});

export const atRiskMembersTool = defineTool<typeof emptyInputSchema, typeof atRiskMembersOutputSchema, ZymmAuthUser>({
  name: "atRiskMembers",
  description: "List members at risk of churn — expired membership or significant outstanding dues.",
  inputSchema: emptyInputSchema,
  outputSchema: atRiskMembersOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const gymId = requireGymId(context);
    const atRisk = members
      .filter((m) => m.gymId === gymId && (m.membershipStatus === "EXPIRED" || m.outstandingDue > 1000))
      .map((m) => ({
        userId: m.userId,
        name: m.name,
        reason: m.membershipStatus === "EXPIRED" ? "membership expired" : `outstanding due of ${m.outstandingDue}`,
      }));
    return { members: atRisk };
  },
});

const pipelineSummaryOutputSchema = z.object({ countsByStage: z.record(z.string(), z.number()) });

export const pipelineSummaryTool = defineTool<typeof emptyInputSchema, typeof pipelineSummaryOutputSchema, ZymmAuthUser>({
  name: "pipelineSummary",
  description: "Get a count of leads/enquiries at each pipeline stage for this gym.",
  inputSchema: emptyInputSchema,
  outputSchema: pipelineSummaryOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const gymId = requireGymId(context);
    const countsByStage: Record<string, number> = {};
    for (const enquiry of enquiries.filter((e) => e.gymId === gymId)) {
      countsByStage[enquiry.status] = (countsByStage[enquiry.status] ?? 0) + 1;
    }
    return { countsByStage };
  },
});

const recoveryQueueOutputSchema = z.object({
  members: z.array(z.object({ userId: z.string(), name: z.string(), outstandingDue: z.number() })),
});

export const recoveryQueueTool = defineTool<typeof emptyInputSchema, typeof recoveryQueueOutputSchema, ZymmAuthUser>({
  name: "recoveryQueue",
  description: "List members with outstanding dues, ordered highest first, for payment follow-up.",
  inputSchema: emptyInputSchema,
  outputSchema: recoveryQueueOutputSchema,
  requiresAuth: true,
  async execute(_input, context) {
    const gymId = requireGymId(context);
    const queue = members
      .filter((m) => m.gymId === gymId && m.outstandingDue > 0)
      .sort((a, b) => b.outstandingDue - a.outstandingDue)
      .map((m) => ({ userId: m.userId, name: m.name, outstandingDue: m.outstandingDue }));
    return { members: queue };
  },
});

export const zymmTools = [
  getDuesStatusTool,
  checkInMemberTool,
  bookTrialVisitTool,
  updateLeadStageTool,
  gymOwnerStatsTool,
  atRiskMembersTool,
  pipelineSummaryTool,
  recoveryQueueTool,
];
