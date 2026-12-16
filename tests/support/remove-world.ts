import type { Actor } from "@/domain/actor";
import type { RemoveLeavePorts } from "@/modules/leave/application/remove-leave-for";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { createInMemoryLeaveRequestRepository } from "./in-memory-leave-request-repository";

export interface Member {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  managerId: string | null;
  departmentManagerId?: string | null;
}

/** A company in memory for the remove-on-behalf use case; `recarried` lists the re-carries it was asked for. */
export function createRemoveWorld(options: {
  people: Member[];
  company?: { timezone: string; allowancePolicy: string } | null;
  leaveTypes?: Record<string, string>;
  loseRace?: boolean;
}) {
  const requests = createInMemoryLeaveRequestRepository();
  const recorded: { before: StoredLeaveRequest; after: StoredLeaveRequest }[] = [];
  const recarried: { personId: string; requestId: string; today: string }[] = [];
  const people = new Map(options.people.map((p) => [p.id, p]));
  const company = options.company === undefined ? { timezone: "UTC", allowancePolicy: "annual_calendar_year" } : options.company;
  const ports = (actor: Actor): RemoveLeavePorts<StoredLeaveRequest, Member> => ({
    findOwner: async (id) => {
      const row = await requests.find(actor.companyId, id);
      return row ? { userId: row.userId } : undefined;
    },
    lockPerson: async (userId) => people.get(userId),
    ownershipOf: async (p) => ({ id: p.id, companyId: actor.companyId, managerId: p.managerId, departmentManagerId: p.departmentManagerId ?? null }),
    lockRequest: (id) => requests.find(actor.companyId, id),
    company: async () => company ?? undefined,
    setCancelled: async (before, reason) =>
      options.loseRace ? undefined : requests.updateStatusIfCurrent({ companyId: actor.companyId, id: before.id, from: before.status }, { status: "cancelled", decisionNote: reason }),
    recordRemoved: async (before, after) => {
      recorded.push({ before, after });
    },
    recarryIfLastYear: async ({ person, before, today }) => {
      if (person.isActive && Number(before.startDate.slice(0, 4)) < Number(today.slice(0, 4))) {
        recarried.push({ personId: person.id, requestId: before.id, today });
      }
      const name = options.leaveTypes?.[before.leaveTypeId];
      return name ? { name } : undefined;
    },
    contacts: async (ids) =>
      new Map(ids.flatMap((id) => (id && people.get(id)?.isActive ? [[id, people.get(id) as Member] as const] : []))),
  });
  return { requests, recorded, recarried, ports };
}
