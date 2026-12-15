import type { Role } from "@/domain/actor";
import type { DayPortion, LeaveStatus } from "@/modules/leave/domain";
import type { ServiceResult } from "@/shared/lib/result";

/**
 * What the leave module needs from storage, named for the question it asks. The Drizzle
 * implementation is `infrastructure/drizzle-leave-request-store.ts`; tests use an
 * in-memory one, and both pass the same contract (`tests/support/leave-request-repository.contract.ts`).
 * Data crosses this port as plain values: a table row never leaves the infrastructure layer.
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

/** The dates of one active (pending or approved) request, for overlap checks. */
export interface ActiveRange {
  readonly id: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly dayPortion: DayPortion;
}

export interface LeaveRequestRepository {
  insert(request: NewStoredLeaveRequest): Promise<StoredLeaveRequest>;
  /** A request of the company; another company's reads as `undefined`. */
  find(companyId: string, id: string): Promise<StoredLeaveRequest | undefined>;
  /** The person's pending and approved requests whose dates intersect `[from, to]`, both ends included. */
  findActiveOverlapping(userId: string, from: string, to: string): Promise<ActiveRange[]>;
  /** How many requests, in any status, the person created in the last `minutes`. */
  countRecentByRequester(userId: string, minutes: number): Promise<number>;
  /**
   * Compare-and-set: moves the request from `from` to `set.status` only if it is still in
   * `from` (and, when given, still assigned to `approverId`). `undefined` when it was not.
   */
  updateStatusIfCurrent(
    where: { companyId: string; id: string; from: LeaveStatus; approverId?: string | undefined },
    set: { status: LeaveStatus; decidedAt?: Date; decisionNote?: string | null },
  ): Promise<StoredLeaveRequest | undefined>;
}

/** The requester as routing needs them. */
export interface RoutingRequester {
  readonly id: string;
  readonly role: Role;
  readonly canSelfApprove: boolean;
  readonly managerId: string | null;
  readonly departmentId: string | null;
}

/**
 * Who decides a new request: `auto_approve` books it at once (`approverId` is recorded as
 * the decider, `informId` is someone to tell in heads-up mode), `route` leaves it pending
 * for `approverId` (or any admin).
 */
export type RoutingDecision =
  | { readonly kind: "auto_approve"; readonly approverId: string; readonly informId?: string | null }
  | { readonly kind: "route"; readonly approverId: string };

/**
 * Leave's question to approvals: who decides this person's request now? Leave owns the port;
 * `@/modules/approvals/router` implements it, so approvals depends on leave and not the other
 * way round. `no_approver` comes back as an error value.
 */
export interface ApprovalRouter {
  route(requester: RoutingRequester): Promise<ServiceResult<RoutingDecision>>;
}
