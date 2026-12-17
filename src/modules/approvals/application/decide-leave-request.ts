import "server-only";
import type { Actor } from "@/domain/actor";
import { DomainError } from "@/domain/errors";
import { canDecide, decidesByAssignment } from "@/domain/leave-permissions";
import { summarize } from "@/modules/audit/recording";
import { assertTransition } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import type { Notification } from "@/modules/notifications";

/**
 * What deciding a request asks of the world, one question per method (see
 * `CancelLeavePorts` for the pattern). `decideLeaveRequest` supplies the Drizzle versions
 * inside one transaction; `tests/support/decide-world.ts` supplies a fake.
 */
export interface DecideLeavePorts<R extends StoredLeaveRequest = StoredLeaveRequest> {
  /** The company's request, held for update until the unit of work ends. */
  lockRequest(id: string): Promise<R | undefined>;
  /** Who the approval rule picks now for the person's pending requests (see `currentApprover`). */
  currentApprover(userId: string): Promise<string | null>;
  /**
   * Compare-and-set from `pending`: `undefined` when the request moved meanwhile, or, when
   * `approverId` is given, is no longer assigned to them.
   */
  decide(
    before: R,
    change: { to: "approved" | "rejected"; decidedAt: Date; decisionNote: string | null; onlyIfAssignedTo?: string | undefined },
  ): Promise<R | undefined>;
  /** Writes the audit row and the `leave.approved` / `leave.rejected` event. */
  recordDecision(event: "approved" | "rejected", before: R, after: R): Promise<void>;
  contacts(ids: readonly (string | null)[]): Promise<Map<string, { id: string; name: string; email: string }>>;
  leaveTypeName(id: string): Promise<string | undefined>;
}

export interface DecideFacts {
  requestId: string;
  to: "approved" | "rejected";
  reason: string | null;
  /** Decide only while the request is assigned to this person (an email's Approve link). */
  assignedTo?: string | undefined;
}

/**
 * Approves or rejects a pending request and says whom to email. Refusals are thrown as
 * `DomainError` (`not_found`, `forbidden`, `invalid_transition`, `conflict`), so the unit of
 * work around it rolls back.
 */
export async function decideLeaveCore<R extends StoredLeaveRequest>(
  ports: DecideLeavePorts<R>,
  env: { actor: Actor; now: Date; appUrl: string },
  facts: DecideFacts,
): Promise<{ result: R; notify: Notification[] }> {
  const { actor } = env;
  const before = await ports.lockRequest(facts.requestId);
  if (!before) throw new DomainError("not_found");
  const byAssignment = decidesByAssignment(actor, before);
  const current = byAssignment && before.approverId === actor.id ? await ports.currentApprover(before.userId) : null;
  if (!canDecide(actor, before, current)) throw new DomainError("forbidden");
  if (facts.assignedTo !== undefined && (facts.assignedTo !== actor.id || before.approverId !== actor.id)) {
    throw new DomainError("forbidden");
  }
  assertTransition(before.status, facts.to);

  const after = await ports.decide(before, {
    to: facts.to,
    decidedAt: env.now,
    decisionNote: facts.reason,
    onlyIfAssignedTo: byAssignment || facts.assignedTo !== undefined ? actor.id : undefined,
  });
  if (!after) throw new DomainError("conflict");
  await ports.recordDecision(facts.to, before, after);

  const requester = (await ports.contacts([after.userId])).get(after.userId);
  if (!requester) return { result: after, notify: [] };
  const leave = summarize(after, requester, (await ports.leaveTypeName(after.leaveTypeId)) ?? "Time off");
  const data = { requestId: after.id, recipientName: requester.name, leave, reason: facts.reason, link: `${env.appUrl}/` };
  const type = facts.to === "approved" ? "leave.approved" : "leave.rejected";
  return { result: after, notify: [{ type, to: requester.email, data }] };
}
