import type { Actor } from "@/domain/actor";
import type { CancelLeavePorts } from "@/modules/leave/application/cancel-leave-request";
import type { LeaveRequestRepository, StoredLeaveRequest } from "@/modules/leave/ports";
import { createInMemoryLeaveRequestRepository } from "./in-memory-leave-request-repository";

export interface Person {
  id: string;
  name: string;
  email: string;
  isActive?: boolean;
}

/**
 * A company in memory for the cancel use case: the request store, the people, the company's
 * settings, and what was recorded. `told` is who currently holds a person's requests.
 */
export function createCancelWorld(options: {
  people: Person[];
  settings?: { timezone: string; approvalMode: string } | null;
  leaveTypes?: Record<string, string>;
  told?: Record<string, string | null>;
  /** Makes the compare-and-set lose, as when another request changed the row first. */
  loseRace?: boolean;
}) {
  const requests: LeaveRequestRepository & { all(): readonly StoredLeaveRequest[] } = createInMemoryLeaveRequestRepository();
  const recorded: { before: StoredLeaveRequest; after: StoredLeaveRequest }[] = [];
  const settings = options.settings === undefined ? { timezone: "UTC", approvalMode: "required" } : options.settings;
  const people = new Map(options.people.map((p) => [p.id, p]));
  const ports = (actor: Actor): CancelLeavePorts => ({
    lockRequest: (id) => requests.find(actor.companyId, id),
    companySettings: async () => settings ?? undefined,
    setCancelled: async (before) =>
      options.loseRace ? undefined : requests.updateStatusIfCurrent({ companyId: actor.companyId, id: before.id, from: before.status }, { status: "cancelled" }),
    recordCancelled: async (before, after) => {
      recorded.push({ before, after });
    },
    contacts: async (ids) => {
      const wanted = ids.filter((id): id is string => Boolean(id));
      return new Map(wanted.flatMap((id) => (people.get(id)?.isActive === false || !people.has(id) ? [] : [[id, people.get(id) as Person] as const])));
    },
    leaveTypeName: async (id) => options.leaveTypes?.[id],
    currentApprover: async (userId) => options.told?.[userId] ?? null,
  });
  return { requests, recorded, ports };
}
