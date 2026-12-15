import { DomainError } from "@/domain/errors";
import { type ServiceResult, err, fromDomainError, ok } from "@/shared/lib/result";
import { type DateRange } from "./date-range";
import { type DayCount } from "./day-count";
import { type LeaveStatus, rangesOverlap } from "./leave-request";
import { assertCancellableOn } from "./request-status";

/**
 * The leave request as the rules see it: plain data, changed only by the functions below,
 * which return a new value and the events the change records. No database, clock or
 * framework: `today` and the requester's other active requests are passed in.
 */
export interface LeaveRequest {
  readonly id: string;
  readonly userId: string;
  readonly leaveTypeId: string;
  readonly range: DateRange;
  readonly days: DayCount;
  readonly status: LeaveStatus;
  readonly approverId: string | null;
}

/**
 * The events a change records, named as the outbox events they become. The names are the
 * published contract (`LEAVE_EVENT_TYPES` in `src/domain/events.ts`, pinned by
 * `tests/unit/modules/leave/events.contract.test.ts`); they are repeated here because that
 * file imports other modules' domains and would make the domains cyclic.
 */
const LEAVE_EVENT_TYPES = {
  requested: "leave.requested",
  approved: "leave.approved",
  rejected: "leave.rejected",
  cancelled: "leave.cancelled",
} as const;
export type LeaveRequestEvent = { readonly type: (typeof LEAVE_EVENT_TYPES)[keyof typeof LEAVE_EVENT_TYPES]; readonly requestId: string };

export interface RequestChange<T> {
  readonly request: T;
  readonly events: readonly LeaveRequestEvent[];
}

export interface SubmitFacts {
  readonly id: string;
  readonly userId: string;
  readonly leaveTypeId: string;
  readonly range: DateRange;
  readonly days: DayCount;
  /** Who decides, from the approval routing; null when nobody does (self-approval). */
  readonly approverId: string | null;
  /** The person's own requests are approved on submit (`user.can_self_approve`). */
  readonly selfApprove: boolean;
  /** The requester's pending and approved requests, to check for overlap. */
  readonly active: readonly { readonly range: DateRange }[];
}

/**
 * A new request: `pending`, or `approved` at once when the person approves their own. Records
 * `leave.requested` (and `leave.approved` when self-approved). Errors: `zero_days` for a range
 * with no working days, `overlapping_request` when it claims time an active request holds.
 */
export function submitRequest(facts: SubmitFacts): ServiceResult<RequestChange<LeaveRequest>> {
  if (facts.days <= 0) return err({ code: "zero_days", message: "That range has no working days." });
  if (facts.active.some((other) => rangesOverlap(facts.range, other.range))) {
    return err({ code: "overlapping_request", message: "You already have time off on some of those dates." });
  }
  const status: LeaveStatus = facts.selfApprove ? "approved" : "pending";
  const request: LeaveRequest = {
    id: facts.id,
    userId: facts.userId,
    leaveTypeId: facts.leaveTypeId,
    range: facts.range,
    days: facts.days,
    status,
    approverId: facts.selfApprove ? null : facts.approverId,
  };
  const events: LeaveRequestEvent[] = [{ type: LEAVE_EVENT_TYPES.requested, requestId: request.id }];
  if (status === "approved") events.push({ type: LEAVE_EVENT_TYPES.approved, requestId: request.id });
  return ok({ request, events });
}

/**
 * Cancels a pending or approved request. `today` is the company's date. Errors:
 * `invalid_transition` (already rejected or cancelled), `past_year_closed`, `leave_taken`.
 */
export function cancelRequest(request: LeaveRequest, today: string): ServiceResult<RequestChange<LeaveRequest>> {
  try {
    assertCancellableOn({ status: request.status, endDate: request.range.endDate }, today);
  } catch (error) {
    return fromDomainError(error);
  }
  return ok({ request: { ...request, status: "cancelled" }, events: [{ type: LEAVE_EVENT_TYPES.cancelled, requestId: request.id }] });
}

/** Approves or rejects a pending request. Error: `invalid_transition` for any other status. */
export function decideRequest(request: LeaveRequest, decision: "approved" | "rejected"): ServiceResult<RequestChange<LeaveRequest>> {
  if (request.status !== "pending") return fromDomainError(new DomainError("invalid_transition", `A ${request.status} request cannot become ${decision}.`));
  const type = decision === "approved" ? LEAVE_EVENT_TYPES.approved : LEAVE_EVENT_TYPES.rejected;
  return ok({ request: { ...request, status: decision }, events: [{ type, requestId: request.id }] });
}
