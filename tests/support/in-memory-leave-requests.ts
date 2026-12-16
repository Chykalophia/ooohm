import type { LeaveStatus } from "@/modules/leave/domain";
import type { NewStoredLeaveRequest, StoredLeaveRequest } from "@/modules/leave/ports";

/**
 * Leave requests in memory, for the fake worlds the use-case tests run on. `updateStatusIfCurrent`
 * is the compare-and-set the Drizzle ports do: it moves a request only if it is still in `from`.
 */
export interface InMemoryLeaveRequests {
  all(): readonly StoredLeaveRequest[];
  insert(request: NewStoredLeaveRequest): Promise<StoredLeaveRequest>;
  /** A request of the company; another company's reads as `undefined`. */
  find(companyId: string, id: string): Promise<StoredLeaveRequest | undefined>;
  updateStatusIfCurrent(
    where: { companyId: string; id: string; from: LeaveStatus; approverId?: string | undefined },
    set: { status: LeaveStatus; decidedAt?: Date; decisionNote?: string | null },
  ): Promise<StoredLeaveRequest | undefined>;
}

export function createInMemoryLeaveRequests(options: { nextId?: () => string } = {}): InMemoryLeaveRequests {
  let counter = 0;
  const nextId = options.nextId ?? (() => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`);
  const rows = new Map<string, StoredLeaveRequest>();

  return {
    all: () => [...rows.values()],
    async insert(request) {
      const row = { ...request, id: nextId(), decidedAt: null, decisionNote: null };
      rows.set(row.id, row);
      return row;
    },
    async find(companyId, id) {
      const row = rows.get(id);
      return row && row.companyId === companyId ? row : undefined;
    },
    async updateStatusIfCurrent(where, set) {
      const row = rows.get(where.id);
      if (!row || row.companyId !== where.companyId || row.status !== where.from) return undefined;
      if (where.approverId !== undefined && row.approverId !== where.approverId) return undefined;
      const next = {
        ...row,
        status: set.status,
        ...(set.decidedAt ? { decidedAt: set.decidedAt } : {}),
        ...(set.decisionNote !== undefined ? { decisionNote: set.decisionNote } : {}),
      };
      rows.set(row.id, next);
      return next;
    },
  };
}
