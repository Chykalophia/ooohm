import "server-only";
import type { Actor } from "@/domain/actor";
import { DomainError } from "@/domain/errors";
import { canCancel } from "@/domain/leave-permissions";
import { todayInTimeZone } from "@/lib/dates";
import { readApprovalMode } from "@/modules/approvals/domain";
import { assertCancellableOn } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { summarize } from "@/modules/audit/recording";
import type { Notification } from "@/modules/notifications";

/**
 * What cancelling a request asks of the world, one question per method. The use case below
 * is written against this and nothing else: {@link cancelLeaveRequest} supplies the Drizzle
 * implementation (all inside one transaction); `tests/support/cancel-world.ts` supplies a fake.
 * `R` is whatever the store returns for a request, so the audit row can take the full row.
 */
export interface CancelLeavePorts<R extends StoredLeaveRequest = StoredLeaveRequest> {
  /** The company's request, held for update until the unit of work ends. */
  lockRequest(id: string): Promise<R | undefined>;
  companySettings(): Promise<{ timezone: string; approvalMode: string } | undefined>;
  /** Compare-and-set on the status the request was read in; `undefined` when it moved meanwhile. */
  setCancelled(before: R): Promise<R | undefined>;
  /** Writes the audit row and the `leave.cancelled` event. */
  recordCancelled(before: R, after: R): Promise<void>;
  /** Active people only, by id. */
  contacts(ids: readonly (string | null)[]): Promise<Map<string, { id: string; name: string; email: string }>>;
  leaveTypeName(id: string): Promise<string | undefined>;
  /** Who holds the person's requests now (see `currentApprover`). */
  currentApprover(userId: string): Promise<string | null>;
}

/**
 * Cancels one of the actor's own requests and says whom to email. Pure of any database or
 * clock: everything arrives through `ports` and `env`. Refusals are thrown as `DomainError`
 * (see the use case for the codes), so the unit of work around it rolls back.
 */
export async function cancelLeaveCore<R extends StoredLeaveRequest>(
  ports: CancelLeavePorts<R>,
  env: { actor: Actor; now: Date; appUrl: string },
  requestId: string,
): Promise<{ result: R; notify: Notification[] }> {
  const { actor, appUrl } = env;
  const before = await ports.lockRequest(requestId);
  if (!before) throw new DomainError("not_found");
  if (!canCancel(actor, before)) throw new DomainError("forbidden");
  const settings = await ports.companySettings();
  if (!settings) throw new DomainError("no_company");
  assertCancellableOn(before, todayInTimeZone(settings.timezone, env.now));

  const after = await ports.setCancelled(before);
  if (!after) throw new DomainError("conflict");
  await ports.recordCancelled(before, after);

  const contacts = await ports.contacts([after.userId, after.approverId]);
  const requester = contacts.get(after.userId);
  const leave = summarize(after, requester, (await ports.leaveTypeName(after.leaveTypeId)) ?? "Time off");
  const notify: Notification[] = [];
  if (requester) {
    notify.push({
      type: "leave.cancelled_requester",
      to: requester.email,
      data: { requestId: after.id, recipientName: requester.name, leave, link: `${appUrl}/` },
    });
  }
  let approver = after.approverId ? contacts.get(after.approverId) : undefined;
  if (readApprovalMode(settings.approvalMode) === "heads_up" && after.approverId === after.userId) {
    const toldId = await ports.currentApprover(after.userId);
    approver = toldId && toldId !== after.userId ? (await ports.contacts([toldId])).get(toldId) : undefined;
  }
  if (approver && approver.id !== actor.id) {
    notify.push({
      type: "leave.cancelled_approver",
      to: approver.email,
      data: { requestId: after.id, recipientName: approver.name, leave, link: `${appUrl}/approvals` },
    });
  }
  return { result: after, notify };
}
