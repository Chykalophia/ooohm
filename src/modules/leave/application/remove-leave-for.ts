import "server-only";
import type { Actor } from "@/domain/actor";
import { DomainError } from "@/domain/errors";
import { canCorrectLeaveFor, type PersonOwnership } from "@/domain/leave-permissions";
import { todayInTimeZone } from "@/lib/dates";
import { summarize } from "@/modules/audit/recording";
import { assertRemovableOn } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import type { Notification } from "@/modules/notifications";
import { personLabel } from "@/modules/people/domain";

/**
 * What removing someone's approved time off asks of the world, one question per method
 * (see `CancelLeavePorts` for the pattern). `P` is the person as the store returns them,
 * handed back to the re-carry.
 */
export interface RemoveLeavePorts<R extends StoredLeaveRequest, P extends { id: string; isActive: boolean }> {
  /** Whose request it is, read without a lock (the person is locked first, then the request). */
  findOwner(requestId: string): Promise<{ userId: string } | undefined>;
  lockPerson(userId: string): Promise<P | undefined>;
  /** The facts that decide who manages the person: their manager, and their department's. */
  ownershipOf(person: P): Promise<PersonOwnership>;
  lockRequest(id: string): Promise<R | undefined>;
  company(): Promise<{ timezone: string; allowancePolicy: string } | undefined>;
  /** Compare-and-set from the status read, setting `decision_note` to the reason. */
  setCancelled(before: R, reason: string): Promise<R | undefined>;
  recordRemoved(before: R, after: R): Promise<void>;
  /**
   * Leave that began last year gives last year's days back too: re-carries them into this
   * year now. Says the leave type's name when it exists.
   */
  recarryIfLastYear(facts: {
    company: { timezone: string; allowancePolicy: string };
    person: P;
    before: R;
    after: R;
    today: string;
  }): Promise<{ name: string } | undefined>;
  contacts(ids: readonly (string | null)[]): Promise<Map<string, { id: string; name: string; email: string }>>;
}

/**
 * Removes the approved leave of someone the actor manages, to correct the record, and says
 * whom to email. Refusals are thrown as `DomainError` so the unit of work rolls back.
 */
export async function removeLeaveCore<R extends StoredLeaveRequest, P extends { id: string; isActive: boolean }>(
  ports: RemoveLeavePorts<R, P>,
  env: { actor: Actor; now: Date; appUrl: string },
  facts: { requestId: string; reason: string },
): Promise<{ result: R; notify: Notification[] }> {
  const { actor } = env;
  // Whose it is, unlocked; then the person, then the request: the order a manager change locks
  // in (person, then their requests), so the two can never deadlock. The person stays locked,
  // so an admin moving them to another manager can't land between the check and the change.
  const owner = await ports.findOwner(facts.requestId);
  if (!owner) throw new DomainError("not_found");
  const person = await ports.lockPerson(owner.userId);
  if (!person || !canCorrectLeaveFor(actor, await ports.ownershipOf(person))) throw new DomainError("forbidden");
  const before = await ports.lockRequest(facts.requestId);
  if (!before || before.userId !== person.id) throw new DomainError("not_found");

  const company = await ports.company();
  if (!company) throw new DomainError("no_company");
  const today = todayInTimeZone(company.timezone, env.now);
  assertRemovableOn(before, today);

  const after = await ports.setCancelled(before, facts.reason);
  if (!after) throw new DomainError("conflict");
  await ports.recordRemoved(before, after);

  const leaveType = await ports.recarryIfLastYear({ company, person, before, after, today });
  const contacts = await ports.contacts([after.userId, actor.id]);
  const them = contacts.get(after.userId);
  const me = contacts.get(actor.id);
  const notify: Notification[] = [];
  if (them) {
    notify.push({
      type: "leave.removed",
      to: them.email,
      data: {
        requestId: after.id,
        recipientName: them.name,
        leave: summarize(after, them, leaveType?.name ?? "Time off"),
        removedByName: me ? personLabel(me) : "",
        reason: facts.reason,
        link: `${env.appUrl}/requests`,
      },
    });
  }
  return { result: after, notify };
}
