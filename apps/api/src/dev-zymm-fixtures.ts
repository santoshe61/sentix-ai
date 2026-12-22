/**
 * Dev-only, in-memory stand-in for Zymm's real Mongoose-backed repositories
 * (`MemberRepository`, `PaymentRepository`, `EnquiryRepository`, `AttendanceService`, per
 * `guides/zymm-integration.md`) — exists purely so `dev-zymm-tools.ts` has something real to
 * read/mutate when exercised through `dev-server.ts`, without needing a database or the actual
 * Zymm codebase. Never imported by `createChatbotServer()` itself, never published (same
 * "dev-only" boundary `dev-server.ts`'s own doc comment already draws) — this is a testing
 * fixture, not a reference implementation of how a real deployment should store data.
 *
 * Two fake gyms, each with its own members/enquiries, so gym-scoping (every tool in
 * `dev-zymm-tools.ts` filters by `context.authUser.gymId`) is actually exercisable: authenticate
 * as `{ gymId: "gym-1" }` vs `{ gymId: "gym-2" }` (via `chatbot.setAuth(...)` — see
 * `dev-server.ts`'s `verifyAuth`) and confirm each gym only ever sees its own data.
 */

export type MembershipStatus = "ACTIVE" | "EXPIRED" | "PAUSED" | "CANCELLED";
export type LeadStage = "NEW" | "CONTACTED" | "QUALIFIED" | "TRIAL_BOOKED" | "TRIAL_ATTENDED" | "PROPOSAL" | "WON" | "LOST" | "DORMANT";

export interface FixtureMember {
  userId: string;
  gymId: string;
  name: string;
  membershipStatus: MembershipStatus;
  membershipEndDate: string | null;
  outstandingDue: number;
  lastAttendanceDate: string | null;
}

export interface FixtureEnquiry {
  enquiryId: string;
  gymId: string;
  name: string;
  status: LeadStage;
}

export const FIXTURE_GYM_IDS = ["gym-1", "gym-2"] as const;

export const members: FixtureMember[] = [
  { userId: "member-1", gymId: "gym-1", name: "Asha Rao", membershipStatus: "ACTIVE", membershipEndDate: "2026-12-31", outstandingDue: 0, lastAttendanceDate: "2026-09-01" },
  { userId: "member-2", gymId: "gym-1", name: "Vikram Shah", membershipStatus: "ACTIVE", membershipEndDate: "2026-10-15", outstandingDue: 1500, lastAttendanceDate: "2026-08-10" },
  { userId: "member-3", gymId: "gym-1", name: "Priya Nair", membershipStatus: "EXPIRED", membershipEndDate: "2026-07-01", outstandingDue: 3000, lastAttendanceDate: "2026-06-20" },
  { userId: "member-4", gymId: "gym-2", name: "Karan Mehta", membershipStatus: "ACTIVE", membershipEndDate: "2026-11-30", outstandingDue: 0, lastAttendanceDate: "2026-09-02" },
  { userId: "member-5", gymId: "gym-2", name: "Neha Kapoor", membershipStatus: "PAUSED", membershipEndDate: "2026-12-01", outstandingDue: 500, lastAttendanceDate: "2026-07-15" },
];

export const enquiries: FixtureEnquiry[] = [
  { enquiryId: "enquiry-1", gymId: "gym-1", name: "Rahul Verma", status: "NEW" },
  { enquiryId: "enquiry-2", gymId: "gym-1", name: "Simran Kaur", status: "QUALIFIED" },
  { enquiryId: "enquiry-3", gymId: "gym-1", name: "Arjun Iyer", status: "TRIAL_BOOKED" },
  { enquiryId: "enquiry-4", gymId: "gym-2", name: "Divya Menon", status: "CONTACTED" },
];

const ALLOWED_LEAD_TRANSITIONS: Record<LeadStage, LeadStage[]> = {
  NEW: ["CONTACTED", "LOST", "DORMANT"],
  CONTACTED: ["QUALIFIED", "LOST", "DORMANT"],
  QUALIFIED: ["TRIAL_BOOKED", "LOST", "DORMANT"],
  TRIAL_BOOKED: ["TRIAL_ATTENDED", "LOST", "DORMANT"],
  TRIAL_ATTENDED: ["PROPOSAL", "LOST", "DORMANT"],
  PROPOSAL: ["WON", "LOST", "DORMANT"],
  WON: [],
  LOST: ["DORMANT"],
  DORMANT: ["CONTACTED"],
};

/** Mirrors `AttendanceService.manualCheckIn`'s real rules closely enough to be testable: blocks
 *  a non-`ACTIVE` membership and a same-day double check-in. Throws a plain `Error` on either —
 *  surfaces as a normal `tool_result` error, narrated conversationally, no special handling
 *  needed in the tool itself (same "let the real service's own rules do the work" pattern the
 *  guide describes for the real implementation). */
export function checkInMember(gymId: string, userId: string): { checkedInAt: string } {
  const member = members.find((m) => m.gymId === gymId && m.userId === userId);
  if (!member) throw new Error(`No member ${userId} found for this gym`);
  if (member.membershipStatus !== "ACTIVE") throw new Error(`Cannot check in — membership is ${member.membershipStatus}`);
  const now = new Date().toISOString();
  if (member.lastAttendanceDate === now.slice(0, 10)) throw new Error("Already checked in today");
  member.lastAttendanceDate = now.slice(0, 10);
  return { checkedInAt: now };
}

/** Mirrors `EnquiryService.bookTrial`'s state check: only a lead not already past the
 *  trial-booking stage can have a trial booked. */
export function bookTrialVisit(gymId: string, enquiryId: string, trialDate: string): void {
  const enquiry = enquiries.find((e) => e.gymId === gymId && e.enquiryId === enquiryId);
  if (!enquiry) throw new Error(`No enquiry ${enquiryId} found for this gym`);
  if (!["NEW", "CONTACTED", "QUALIFIED", "DORMANT"].includes(enquiry.status)) {
    throw new Error(`Cannot book a trial — lead is already at stage ${enquiry.status}`);
  }
  enquiry.status = "TRIAL_BOOKED";
  void trialDate; // recorded nowhere else in this fixture — a real deployment would persist it
}

/** Mirrors `EnquiryService.updateStatus`'s own state-machine enforcement
 *  (`ALLOWED_TRANSITIONS`) — an out-of-order transition throws, same as the real service. */
export function updateLeadStage(gymId: string, enquiryId: string, status: LeadStage): void {
  const enquiry = enquiries.find((e) => e.gymId === gymId && e.enquiryId === enquiryId);
  if (!enquiry) throw new Error(`No enquiry ${enquiryId} found for this gym`);
  if (!ALLOWED_LEAD_TRANSITIONS[enquiry.status].includes(status)) {
    throw new Error(`Cannot move a lead from ${enquiry.status} to ${status}`);
  }
  enquiry.status = status;
}
