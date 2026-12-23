import "server-only";
import type { CalendarDate } from "@/domain/calendar-date";
import type { DayPortion, LeaveStatus } from "@/modules/leave/domain";

/** Who is asking for the inbox, and whether they see every pending request in the company. */
export interface InboxScope {
  companyId: string;
  deciderId: string;
  isAdmin: boolean;
  /**
   * Narrows an admin's inbox: `mine` is what is assigned to them or to nobody, `others`
   * what is assigned to someone else. Omitted, the whole inbox. A non-admin's inbox is
   * all `mine`.
   */
  part?: "mine" | "others";
}

/** A requester's active request dates in a range (for overlap and calendar checks). */
export interface ActiveRequestRangeDto {
  id: string;
  startDate: CalendarDate;
  endDate: CalendarDate;
  dayPortion: DayPortion;
}

/** Compare-and-set filter for updating a leave request's status. */
export interface UpdateLeaveStatusWhereDto {
  companyId: string;
  id: string;
  from: LeaveStatus;
  approverId?: string | undefined;
}

/** Fields changed when updating a leave request's status. */
export interface UpdateLeaveStatusSetDto {
  status: LeaveStatus;
  decidedAt?: Date;
  decisionNote?: string | null;
}

/** Compare-and-set filter for reassigning a pending leave request. */
export interface ReassignLeaveWhereDto {
  companyId: string;
  id: string;
  from: string | null;
}

/** One of a person's own requests with leave type and approver names resolved. */
export interface OwnLeaveRequestDto {
  id: string;
  cursor: string;
  startDate: CalendarDate;
  endDate: CalendarDate;
  dayPortion: DayPortion;
  days: number;
  status: LeaveStatus;
  note: string | null;
  decisionNote: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  leaveTypeName: string;
  leaveTypeColor: string;
  approverId: string | null;
  approverName: string | null;
}

/** One pending request in the approvals inbox. */
export interface InboxItemDto {
  id: string;
  cursor: string;
  startDate: CalendarDate;
  endDate: CalendarDate;
  dayPortion: DayPortion;
  days: number;
  note: string | null;
  createdAt: Date;
  leaveTypeName: string;
  leaveTypeColor: string;
  requesterId: string;
  requesterName: string;
  requesterEmail: string;
  requesterDepartmentId: string | null;
  requesterDepartmentName: string | null;
  approverId: string | null;
  approverName: string | null;
}

/** Filter for listing a decider's recent decisions. */
export interface RecentDecisionsQueryDto {
  companyId: string;
  deciderId: string;
  since: Date;
}

/** One request a decider recently approved or rejected. */
export interface RecentDecisionDto {
  auditId: string;
  cursor: string;
  id: string;
  action: string;
  decidedAt: Date;
  status: LeaveStatus;
  startDate: CalendarDate;
  endDate: CalendarDate;
  dayPortion: DayPortion;
  days: number;
  decisionNote: string | null;
  leaveTypeName: string;
  leaveTypeColor: string;
  requesterName: string;
  requesterEmail: string;
}

/** One request as an approver reads it before deciding. */
export interface LeaveRequestForReviewDto {
  id: string;
  status: LeaveStatus;
  approverId: string | null;
  startDate: CalendarDate;
  endDate: CalendarDate;
  dayPortion: DayPortion;
  days: number;
  note: string | null;
  leaveTypeName: string;
  leaveTypeColor: string;
  requesterName: string;
  requesterEmail: string;
}
