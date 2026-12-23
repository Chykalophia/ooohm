import "server-only";
import type { Executor, Transaction } from "@/db/types";
import type { PageRequest } from "@/domain/paging";
import {
  countInbox as countInboxQuery,
  findRequestForReview as findRequestForReviewQuery,
  findRequestOfUser as findRequestOfUserQuery,
  hasApprovedRequest as hasApprovedRequestQuery,
  listActiveRequestsInRange as listActiveRequestsInRangeQuery,
  listInbox as listInboxQuery,
  listPendingAssignedTo as listPendingAssignedToQuery,
  listPendingRequestsInDepartment as listPendingRequestsInDepartmentQuery,
  listPendingRequestsOf as listPendingRequestsOfQuery,
  listPendingSelfRouted as listPendingSelfRoutedQuery,
  listRecentDecisions as listRecentDecisionsQuery,
  lockLeaveRequest as lockLeaveRequestQuery,
  reassignIfCurrent as reassignIfCurrentQuery,
  updateStatusIfCurrent as updateStatusIfCurrentQuery,
} from "@/modules/leave/infrastructure/drizzle-leave-request.repository";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import type {
  ActiveRequestRangeDto,
  InboxItemDto,
  InboxScope,
  LeaveRequestForReviewDto,
  OwnLeaveRequestDto,
  ReassignLeaveWhereDto,
  RecentDecisionDto,
  RecentDecisionsQueryDto,
  UpdateLeaveStatusSetDto,
  UpdateLeaveStatusWhereDto,
} from "./dto";

function toStoredLeaveRequest(row: {
  id: string;
  companyId: string;
  userId: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  dayPortion: StoredLeaveRequest["dayPortion"];
  days: number;
  note: string | null;
  status: StoredLeaveRequest["status"];
  approverId: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}): StoredLeaveRequest {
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

export async function lockLeaveRequest(tx: Transaction, companyId: string, id: string): Promise<StoredLeaveRequest | undefined> {
  const row = await lockLeaveRequestQuery(tx, companyId, id);
  return row ? toStoredLeaveRequest(row) : undefined;
}

export async function listActiveRequestsInRange(
  ex: Executor,
  userId: string,
  from: string,
  to: string,
): Promise<ActiveRequestRangeDto[]> {
  const rows = await listActiveRequestsInRangeQuery(ex, userId, from, to);
  return rows.map((row) => ({
    id: row.id,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
  }));
}

export async function updateStatusIfCurrent(
  ex: Executor,
  where: UpdateLeaveStatusWhereDto,
  set: UpdateLeaveStatusSetDto,
): Promise<StoredLeaveRequest | undefined> {
  const row = await updateStatusIfCurrentQuery(ex, where, set);
  return row ? toStoredLeaveRequest(row) : undefined;
}

export async function listPendingAssignedTo(
  ex: Executor,
  companyId: string,
  approverId: string,
): Promise<StoredLeaveRequest[]> {
  const rows = await listPendingAssignedToQuery(ex, companyId, approverId);
  return rows.map(toStoredLeaveRequest);
}

export async function listPendingRequestsOf(
  ex: Executor,
  companyId: string,
  userId: string,
): Promise<StoredLeaveRequest[]> {
  const rows = await listPendingRequestsOfQuery(ex, companyId, userId);
  return rows.map(toStoredLeaveRequest);
}

export async function listPendingRequestsInDepartment(
  ex: Executor,
  companyId: string,
  departmentId: string,
): Promise<StoredLeaveRequest[]> {
  const rows = await listPendingRequestsInDepartmentQuery(ex, companyId, departmentId);
  return rows.map(toStoredLeaveRequest);
}

export async function listPendingSelfRouted(ex: Executor, companyId: string): Promise<StoredLeaveRequest[]> {
  const rows = await listPendingSelfRoutedQuery(ex, companyId);
  return rows.map(toStoredLeaveRequest);
}

export async function reassignIfCurrent(
  ex: Executor,
  where: ReassignLeaveWhereDto,
  approverId: string | null,
): Promise<StoredLeaveRequest | undefined> {
  const row = await reassignIfCurrentQuery(ex, where, approverId);
  return row ? toStoredLeaveRequest(row) : undefined;
}

export function hasApprovedRequest(ex: Executor, companyId: string, userId: string): Promise<boolean> {
  return hasApprovedRequestQuery(ex, companyId, userId);
}

export async function findRequestOfUser(
  ex: Executor,
  companyId: string,
  userId: string,
  id: string,
): Promise<OwnLeaveRequestDto | undefined> {
  const row = await findRequestOfUserQuery(ex, companyId, userId, id);
  if (!row) return undefined;
  return {
    id: row.id,
    cursor: row.cursor,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
    days: row.days,
    status: row.status,
    note: row.note,
    decisionNote: row.decisionNote,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
    leaveTypeName: row.leaveTypeName,
    leaveTypeColor: row.leaveTypeColor,
    approverId: row.approverId,
    approverName: row.approverName,
  };
}

export async function listInbox(
  ex: Executor,
  scope: InboxScope,
  limit: number,
  page?: PageRequest,
): Promise<InboxItemDto[]> {
  const rows = await listInboxQuery(ex, scope, limit, page);
  return rows.map((row) => ({
    id: row.id,
    cursor: row.cursor,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
    days: row.days,
    note: row.note,
    createdAt: row.createdAt,
    leaveTypeName: row.leaveTypeName,
    leaveTypeColor: row.leaveTypeColor,
    requesterId: row.requesterId,
    requesterName: row.requesterName,
    requesterEmail: row.requesterEmail,
    requesterDepartmentId: row.requesterDepartmentId,
    requesterDepartmentName: row.requesterDepartmentName,
    approverId: row.approverId,
    approverName: row.approverName,
  }));
}

export function countInbox(ex: Executor, scope: InboxScope): Promise<number> {
  return countInboxQuery(ex, scope);
}

export async function listRecentDecisions(
  ex: Executor,
  q: RecentDecisionsQueryDto,
  limit: number,
  page?: PageRequest,
): Promise<RecentDecisionDto[]> {
  const rows = await listRecentDecisionsQuery(ex, q, limit, page);
  return rows.map((row) => ({
    auditId: row.auditId,
    cursor: row.cursor,
    id: row.id,
    action: row.action,
    decidedAt: row.decidedAt,
    status: row.status,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
    days: row.days,
    decisionNote: row.decisionNote,
    leaveTypeName: row.leaveTypeName,
    leaveTypeColor: row.leaveTypeColor,
    requesterName: row.requesterName,
    requesterEmail: row.requesterEmail,
  }));
}

export async function findRequestForReview(
  ex: Executor,
  companyId: string,
  id: string,
): Promise<LeaveRequestForReviewDto | undefined> {
  const row = await findRequestForReviewQuery(ex, companyId, id);
  if (!row) return undefined;
  return {
    id: row.id,
    status: row.status,
    approverId: row.approverId,
    startDate: row.startDate,
    endDate: row.endDate,
    dayPortion: row.dayPortion,
    days: row.days,
    note: row.note,
    leaveTypeName: row.leaveTypeName,
    leaveTypeColor: row.leaveTypeColor,
    requesterName: row.requesterName,
    requesterEmail: row.requesterEmail,
  };
}
