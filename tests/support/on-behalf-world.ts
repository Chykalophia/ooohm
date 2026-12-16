import type { Actor } from "@/domain/actor";
import type { LeaveAssessment, LeaveDraft } from "@/modules/balances";
import { draftRange } from "@/modules/balances";
import type { OnBehalfPorts } from "@/modules/leave/application/add-leave-for";
import type { StoredLeaveRequest } from "@/modules/leave/ports";

export interface Member {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  managerId: string | null;
  departmentManagerId?: string | null;
}

/** A draft assessed as five untracked days, one year, named "PTO": what the fake answers by default. */
export function assessedAs(draft: LeaveDraft): LeaveAssessment {
  return {
    range: draftRange(draft),
    leaveType: { id: draft.leaveTypeId, name: "PTO" },
    days: 5,
    charges: [{ year: 2026, days: 5, before: { tracked: false, used: 0, pending: 0 } }],
  };
}

/**
 * A company in memory for adding leave on someone's behalf. `calls` lists every port asked,
 * in order (the lock order is its first two); `stored`, `days`, `recorded` and `refusals`
 * are what was written. `assess` stands in for `assessLeaveRequest`: return an assessment or
 * throw its refusal.
 */
export function createOnBehalfWorld(options: {
  people: Member[];
  company?: { managersSeeDetails: boolean } | null;
  recentRequests?: number;
  recentRefusals?: number;
  assess?: (person: Member, draft: LeaveDraft) => LeaveAssessment;
  /** People the contacts read leaves out, as if deactivated after the lock. */
  notContacts?: string[];
  /** Makes the compare-and-set lose, as when another request changed the row first. */
  loseRace?: boolean;
}) {
  const people = new Map(options.people.map((p) => [p.id, p]));
  const company = options.company === undefined ? { managersSeeDetails: true } : options.company;
  const calls: string[] = [];
  const stored = new Map<string, StoredLeaveRequest>();
  const days: { requestId: string; charges: LeaveAssessment["charges"] }[] = [];
  const recorded: { event: string; before: StoredLeaveRequest | null; after: StoredLeaveRequest }[] = [];
  const refusals: { subjectId: string; attempted: object }[] = [];
  const asked = <T>(name: string, answer: T) => {
    calls.push(name);
    return answer;
  };

  const ports = (actor: Actor): OnBehalfPorts<StoredLeaveRequest, Member> => ({
    shareLockCompany: async () => asked("shareLockCompany", undefined),
    lockPerson: async (userId) => asked("lockPerson", people.get(userId)),
    ownershipOf: async (p) =>
      asked("ownershipOf", { id: p.id, companyId: actor.companyId, managerId: p.managerId, departmentManagerId: p.departmentManagerId ?? null }),
    company: async () => asked("company", company ?? undefined),
    countRecentRequests: async () => asked("countRecentRequests", options.recentRequests ?? 0),
    countRecentRefusals: async () => asked("countRecentRefusals", options.recentRefusals ?? 0),
    assess: async (person, draft) => asked("assess", options.assess ? options.assess(person, draft) : assessedAs(draft)),
    recordRefusal: async (subjectId, attempted) => {
      refusals.push(asked("recordRefusal", { subjectId, attempted }));
    },
    insertRequest: async (values) => {
      const row = asked("insertRequest", { ...values, id: `req-${stored.size + 1}`, decidedAt: null, decisionNote: null });
      stored.set(row.id, row);
      return row;
    },
    insertRequestDays: async (requestId, charges) => {
      days.push(asked("insertRequestDays", { requestId, charges }));
    },
    setApproved: async (created, decidedAt) => {
      calls.push("setApproved");
      const row = stored.get(created.id);
      if (options.loseRace || row?.status !== "pending") return undefined;
      const next = { ...row, status: "approved" as const, decidedAt };
      stored.set(row.id, next);
      return next;
    },
    recordChange: async (event, before, after) => {
      recorded.push(asked(`record:${event}`, { event, before, after }));
    },
    contacts: async (ids) =>
      asked(
        "contacts",
        new Map(
          ids.flatMap((id) => {
            const p = id ? people.get(id) : undefined;
            return p?.isActive && !options.notContacts?.includes(p.id) ? [[p.id, p] as const] : [];
          }),
        ),
      ),
  });
  return { ports, calls, stored, days, recorded, refusals };
}
