import type { LeaveRequestRepository, StoredLeaveRequest } from "@/modules/leave/ports";

/**
 * The leave request port in memory, for tests that need no database. `now` is the clock the
 * "recent requests" window reads; ids come from `nextId`. It passes the same contract as the
 * Drizzle implementation, which is what keeps it honest.
 */
export function createInMemoryLeaveRequestRepository(options: { now?: () => Date; nextId?: () => string } = {}): LeaveRequestRepository & {
  all(): readonly StoredLeaveRequest[];
} {
  const now = options.now ?? (() => new Date());
  let counter = 0;
  const nextId = options.nextId ?? (() => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`);
  const rows = new Map<string, StoredLeaveRequest & { createdAt: Date }>();
  const plain = ({ createdAt: _createdAt, ...rest }: StoredLeaveRequest & { createdAt: Date }): StoredLeaveRequest => rest;

  return {
    all: () => [...rows.values()].map(plain),
    async insert(request) {
      const row = { ...request, id: nextId(), decidedAt: null, decisionNote: null, createdAt: now() };
      rows.set(row.id, row);
      return plain(row);
    },
    async find(companyId, id) {
      const row = rows.get(id);
      return row && row.companyId === companyId ? plain(row) : undefined;
    },
    async findActiveOverlapping(userId, from, to) {
      return [...rows.values()]
        .filter((r) => r.userId === userId && (r.status === "pending" || r.status === "approved") && r.startDate <= to && r.endDate >= from)
        .map((r) => ({ id: r.id, startDate: r.startDate, endDate: r.endDate, dayPortion: r.dayPortion }));
    },
    async countRecentByRequester(userId, minutes) {
      const since = now().getTime() - minutes * 60_000;
      return [...rows.values()].filter((r) => r.userId === userId && r.createdAt.getTime() > since).length;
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
      return plain(next);
    },
  };
}
