import "server-only";
import type { Executor } from "@/db/types";
import type { ActiveRange, LeaveRequestRepository, StoredLeaveRequest } from "@/modules/leave/ports";
import {
  type LeaveRequestRow,
  countRecentRequests,
  findLeaveRequest,
  insertLeaveRequest,
  listActiveRequestsInRange,
  updateStatusIfCurrent,
} from "./drizzle-leave-request.repository";

/** A row as the port's plain value: only the fields the port promises. */
function toStored(row: LeaveRequestRow): StoredLeaveRequest {
  return {
    id: row.id,
    companyId: row.companyId,
    userId: row.userId,
    leaveTypeId: row.leaveTypeId,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
    days: row.days,
    note: row.note,
    status: row.status,
    approverId: row.approverId,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
  };
}

/** The port over today's queries, on `ex` (the pool or an open transaction). */
export function createDrizzleLeaveRequestRepository(ex: Executor): LeaveRequestRepository {
  return {
    async insert(request) {
      return toStored(await insertLeaveRequest(ex, request));
    },
    async find(companyId, id) {
      const row = await findLeaveRequest(ex, companyId, id);
      return row ? toStored(row) : undefined;
    },
    async findActiveOverlapping(userId, from, to): Promise<ActiveRange[]> {
      return listActiveRequestsInRange(ex, userId, from, to);
    },
    countRecentByRequester: (userId, minutes) => countRecentRequests(ex, userId, minutes),
    async updateStatusIfCurrent(where, set) {
      const row = await updateStatusIfCurrent(ex, where, set);
      return row ? toStored(row) : undefined;
    },
  };
}
