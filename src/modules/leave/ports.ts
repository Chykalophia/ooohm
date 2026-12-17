import type { Role } from "@/domain/actor";
import type { DayPortion, LeaveStatus } from "@/modules/leave/domain";

/**
 * A leave request as the use cases see it: plain values, never a table row. The Drizzle
 * ports return these from the repository; the fake worlds in `tests/support/` hold them in memory.
 */
export interface StoredLeaveRequest {
  readonly id: string;
  readonly companyId: string;
  readonly userId: string;
  readonly leaveTypeId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly dayPortion: DayPortion;
  readonly days: number;
  readonly note: string | null;
  readonly status: LeaveStatus;
  readonly approverId: string | null;
  readonly decidedAt: Date | null;
  readonly decisionNote: string | null;
}

export type NewStoredLeaveRequest = Omit<StoredLeaveRequest, "id" | "decidedAt" | "decisionNote">;

/** The requester as routing needs them. */
export interface RoutingRequester {
  readonly id: string;
  readonly role: Role;
  readonly canSelfApprove: boolean;
  readonly managerId: string | null;
  readonly departmentId: string | null;
}

