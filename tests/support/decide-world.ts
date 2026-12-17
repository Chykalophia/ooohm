import type { Actor } from "@/domain/actor";
import type { DecideLeavePorts } from "@/modules/approvals/application/decide-leave-request";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { createInMemoryLeaveRequestRepository } from "./in-memory-leave-request-repository";

export interface Person {
  id: string;
  name: string;
  email: string;
  isActive?: boolean;
}

/** A company in memory for the decide use case: requests, people, who the rule picks now, and what was recorded. */
export function createDecideWorld(options: {
  people: Person[];
  leaveTypes?: Record<string, string>;
  /** Who the approval rule picks now, by requester. */
  picks?: Record<string, string | null>;
}) {
  const requests = createInMemoryLeaveRequestRepository();
  const recorded: { event: string; before: StoredLeaveRequest; after: StoredLeaveRequest }[] = [];
  const people = new Map(options.people.map((p) => [p.id, p]));
  const ports = (actor: Actor): DecideLeavePorts => ({
    lockRequest: (id) => requests.find(actor.companyId, id),
    currentApprover: async (userId) => options.picks?.[userId] ?? null,
    decide: (before, change) =>
      requests.updateStatusIfCurrent(
        { companyId: actor.companyId, id: before.id, from: "pending", approverId: change.onlyIfAssignedTo },
        { status: change.to, decidedAt: change.decidedAt, decisionNote: change.decisionNote },
      ),
    recordDecision: async (event, before, after) => {
      recorded.push({ event, before, after });
    },
    contacts: async (ids) =>
      new Map(ids.flatMap((id) => (id && people.get(id) && people.get(id)?.isActive !== false ? [[id, people.get(id) as Person] as const] : []))),
    leaveTypeName: async (id) => options.leaveTypes?.[id],
  });
  return { requests, recorded, ports };
}
