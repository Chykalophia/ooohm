import "server-only";
import type { Actor } from "@/domain/actor";
import { remainingAfter, resolveAllowancePolicy, type RequestCost } from "@/modules/balances/domain";
import { DomainError } from "@/domain/errors";
import { LEAVE_ADD_REFUSED_AUDIT_ACTION } from "@/domain/events";
import { isUuid } from "@/domain/ids";
import { personLabel } from "@/modules/people/domain";
import type { PersonOwnership } from "@/domain/leave-permissions";
import { assertValidRange, normalizeNote } from "@/modules/leave/domain";
import type { Executor, Transaction } from "@/db/types";
import type { ServiceContext } from "@/server/context";
import { attempt, type ServiceResult } from "@/shared/lib/result";
import { insertRequestDays } from "@/modules/balances/read-model";
import { countRecentActions } from "@/modules/audit/read-model";
import { recordAuditOnly } from "@/modules/audit/read-model";
import { findCompany, shareLockCompany } from "@/modules/organisation/read-model";
import { findDepartment } from "@/modules/organisation/read-model";
import { countRecentRequests, findLeaveRequest, insertLeaveRequest, lockLeaveRequest, updateStatusIfCurrent } from "@/modules/leave/infrastructure/drizzle-leave-request.repository";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { findLeaveTypeForAdmin } from "@/modules/organisation/read-model";
import { findPerson, lockPerson, type PersonDto } from "@/modules/people/read-model";
import { assessLeaveRequest, draftRange, type LeaveDraft } from "@/modules/balances";
import { activeContacts, recordLeaveChange } from "@/modules/audit/recording";
import type { SubmitLeaveInput } from "@/modules/leave/application/leave-requests";
import { commitThenNotify } from "@/modules/notifications";
import { type RemoveLeavePorts, removeLeaveCore } from "@/modules/leave/application/remove-leave-for";
import { recarryMemberLeaveType } from "@/modules/balances";
import { withCompany } from "@/server/tenant";
import {
  type AddForAccessPorts,
  addForAccess,
  addLeaveForCore,
  assessShown,
  type OnBehalfPorts,
  REFUSED_ADD_LIMIT,
} from "@/modules/leave/application/add-leave-for";

export { REFUSED_ADD_LIMIT };

/**
 * The facts about `person` that decide who manages them ({@link PersonOwnership}):
 * their manager, and their department's manager (one read, when they have a department).
 */
async function ownershipOf(ex: Executor, companyId: string, person: Pick<PersonDto, "id" | "managerId" | "departmentId">): Promise<PersonOwnership> {
  const department = person.departmentId ? await findDepartment(ex, companyId, person.departmentId) : undefined;
  return { id: person.id, companyId, managerId: person.managerId, departmentManagerId: department?.managerId ?? null };
}

/** {@link AddForAccessPorts} over `ex`: the preview reads with `ctx.db`, the add under its locks. */
function accessPortsFor(ex: Executor, companyId: string): AddForAccessPorts<PersonDto> {
  return {
    ownershipOf: (person) => ownershipOf(ex, companyId, person),
    company: () => findCompany(ex, companyId),
  };
}

/** {@link assessLeaveRequest} for `person`, its shortfall shown or hidden as {@link assessShown} says. */
function assessFor(ex: Executor, actor: Actor, person: PersonDto, draft: LeaveDraft, seesBalance: boolean) {
  return assessShown(() => assessLeaveRequest(ex, { id: person.id, companyId: actor.companyId }, draft), person, seesBalance);
}

/**
 * What adding this time off for `userId` would cost, for the live preview on their team
 * page. Runs the checks {@link addLeaveFor} runs, without writing anything. What they
 * would have left is shown only to someone who may see their balance; for anyone else
 * the preview skips the balance check too and gives the cost alone, so its answer never
 * differs by how many days are left (a silent, repeatable yes or no would let them work
 * the balance out). {@link addLeaveFor} still refuses leave that doesn't fit.
 * `personName` is how the preview names them.
 *
 * @throws DomainError as {@link addLeaveFor}, minus `rate_limited`, and minus
 *   `insufficient_balance` for someone who may not see the balance.
 */
export async function previewLeaveFor(
  ctx: ServiceContext,
  actor: Actor,
  userId: string,
  draft: LeaveDraft,
): Promise<{ cost: RequestCost; personName: string }> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    if (!isUuid(userId)) throw new DomainError("not_found");
    const person = await findPerson(ctx.db, actor.companyId, userId);
    const { seesBalance } = await addForAccess(accessPortsFor(ctx.db, actor.companyId), actor, person);
    const assessment = seesBalance
      ? await assessFor(ctx.db, actor, person as PersonDto, draft, seesBalance)
      : await assessLeaveRequest(ctx.db, { id: userId, companyId: actor.companyId }, draft, { checkBalance: false });
    const years = assessment.charges.map(({ year, days, before }) => ({ year, days, remainingAfter: seesBalance ? remainingAfter(before, days) : null }));
    return { cost: { days: assessment.days, years }, personName: personLabel(person as PersonDto) };
  });
}

/**
 * Leave that began last year gives last year's days back too: re-carries them into this
 * year now, as the rollover would, rather than at its next nightly run.
 */
async function recarryIfLastYear(
  tx: Transaction,
  actor: Actor,
  facts: {
    company: { timezone: string; allowancePolicy: string };
    person: PersonDto;
    before: StoredLeaveRequest;
    after: StoredLeaveRequest;
    today: string;
  },
) {
  const { company, person, before, after, today } = facts;
  const leaveType = await findLeaveTypeForAdmin(tx, actor.companyId, after.leaveTypeId);
  const currentYear = Number(today.slice(0, 4));
  if (leaveType && person.isActive && Number(before.startDate.slice(0, 4)) < currentYear) {
    await recarryMemberLeaveType(tx, {
      companyId: actor.companyId,
      timezone: company.timezone,
      policy: resolveAllowancePolicy(company.allowancePolicy),
      member: person,
      leaveType,
      closingYear: currentYear - 1,
      source: actor.source,
    });
  }

  return leaveType;
}

/**
 * Adds time off for someone else, approved on the spot: an admin for anyone in their
 * company, or a manager for the people who report to them directly or whose department
 * they manage. For when the person
 * can't or didn't ask themself (they called in sick, or the leave was agreed in person).
 *
 * Counted and checked exactly as the person's own request would be
 * ({@link assessLeaveRequest}: working days, holidays, overlaps and a tracked balance),
 * under the person's member lock so it cannot race their own submits. It is stored as
 * theirs, with the one adding it as its approver, and is recorded as `requested` then
 * `approved`, both by the one adding it, so the audit log and the outbox name who did
 * it. The person is emailed; they can cancel it from "Your requests" as any of their
 * own requests.
 *
 * Someone who may not see the person's balance is throttled in probing it by refusals: each
 * add refused for want of days is audited (`leave_request.add_refused`, naming them and
 * the person, committed while the add itself writes nothing), and after
 * {@link REFUSED_ADD_LIMIT} of those in `REFUSED_ADD_WINDOW_MINUTES` every add of
 * theirs for that person is `rate_limited` until the window passes, before the balance
 * is looked at.
 *
 * @returns `ok` with the stored request, `approved`, with `personName`: how a confirmation
 *   names them. Otherwise `err`, with the code of {@link assessLeaveRequest}'s failures, plus
 *   `not_found` (nobody active by that id in the company), `forbidden` (not an admin, their
 *   manager or their department's manager, or the actor themself) and `rate_limited` (as for
 *   the person's own submits, or past the refusals above).
 */
export function addLeaveFor(
  ctx: ServiceContext,
  actor: Actor,
  userId: string,
  input: SubmitLeaveInput,
): Promise<ServiceResult<StoredLeaveRequest & { personName: string }>> {
  return attempt(() => addLeave(ctx, actor, userId, input));
}

async function addLeave(
  ctx: ServiceContext,
  actor: Actor,
  userId: string,
  input: SubmitLeaveInput,
): Promise<StoredLeaveRequest & { personName: string }> {
  assertValidRange(draftRange(input));
  const note = normalizeNote(input.note);
  if (!isUuid(userId)) throw new DomainError("not_found");
  if (!isUuid(input.leaveTypeId)) throw new DomainError("leave_type_unavailable");

  const added = await commitThenNotify(ctx, actor.companyId, (tx) =>
    addLeaveForCore(onBehalfPortsFor(tx, actor), { actor, now: ctx.now(), appUrl: ctx.appUrl }, { userId, input, note }),
  );
  // Refused for want of days by someone who may not see the balance: its audit row committed.
  if (!added) throw new DomainError("insufficient_balance");
  return added;
}

/** {@link OnBehalfPorts} over one open transaction. */
function onBehalfPortsFor(tx: Transaction, actor: Actor): OnBehalfPorts<StoredLeaveRequest, PersonDto> {
  const { companyId } = actor;
  const refusals = { companyId, actorId: actor.id, actions: [LEAVE_ADD_REFUSED_AUDIT_ACTION] };
  return {
    ...accessPortsFor(tx, companyId),
    shareLockCompany: () => shareLockCompany(tx, companyId),
    lockPerson: (userId) => lockPerson(tx, companyId, userId),
    countRecentRequests: (userId, minutes) => countRecentRequests(tx, userId, minutes),
    countRecentRefusals: (subjectUserId, minutes) => countRecentActions(tx, { ...refusals, subjectUserId }, minutes),
    assess: (person, draft) => assessLeaveRequest(tx, { id: person.id, companyId }, draft),
    recordRefusal: (subjectId, attempted) =>
      recordAuditOnly(tx, {
        source: actor.source,
        audit: {
          companyId,
          action: LEAVE_ADD_REFUSED_AUDIT_ACTION,
          entityType: "user",
          entityId: subjectId,
          subjectUserId: subjectId,
          before: null,
          after: attempted,
        },
      }),
    insertRequest: (values) => insertLeaveRequest(tx, values),
    insertRequestDays: (requestId, charges) => insertRequestDays(tx, requestId, charges),
    setApproved: (created, decidedAt) =>
      updateStatusIfCurrent(tx, { companyId, id: created.id, from: "pending" }, { status: "approved", decidedAt }),
    recordChange: (event, before, after) => recordLeaveChange(tx, { event, before, after, source: actor.source }),
    contacts: (ids) => activeContacts(tx, companyId, ids),
  };
}

/**
 * Removes someone's approved time off to correct the record: it was entered by mistake,
 * twice, or they worked those days after all. Their direct manager or an admin may
 * ({@link canCorrectLeaveFor}), for approved leave of the open year, past leave included
 * (the person can no longer cancel that themself; see `isLeaveOver`). A closed year's
 * leave is corrected with a balance adjustment instead.
 *
 * The request becomes `cancelled`, with the reason in `decision_note`, and is recorded as
 * `cancelled` by the one removing it, so the audit log and the outbox name who did it and
 * why (the audit row's `before` keeps the approver's earlier note). Its days are back in
 * the person's balance (leave that began last year re-carries last year's unused days at
 * once). The person is emailed. To change the dates, remove it and add
 * the right ones ({@link addLeaveFor}).
 *
 * @returns `ok` with the cancelled request, or `err` with `invalid_input` (no reason, or one
 *   over the note limit), `not_found`, `forbidden` (not an admin or their manager, or their
 *   own leave), `invalid_transition` (not approved), `past_year_closed`, or `conflict` when
 *   it changed concurrently.
 */
export function removeLeaveFor(ctx: ServiceContext, actor: Actor, requestId: string, reason: string): Promise<ServiceResult<StoredLeaveRequest>> {
  return attempt(() => removeLeave(ctx, actor, requestId, reason));
}

async function removeLeave(ctx: ServiceContext, actor: Actor, requestId: string, reason: string): Promise<StoredLeaveRequest> {
  const why = normalizeNote(reason, "reason");
  if (!why) throw new DomainError("invalid_input", "Say why it's being removed.", { field: "reason" });
  if (!isUuid(requestId)) throw new DomainError("not_found");

  return commitThenNotify(ctx, actor.companyId, (tx) =>
    removeLeaveCore(removePortsFor(tx, actor), { actor, now: ctx.now(), appUrl: ctx.appUrl }, { requestId, reason: why }),
  );
}

/** {@link RemoveLeavePorts} over one open transaction. */
function removePortsFor(tx: Transaction, actor: Actor): RemoveLeavePorts<StoredLeaveRequest, PersonDto> {
  const { companyId } = actor;
  return {
    findOwner: (id) => findLeaveRequest(tx, companyId, id),
    lockPerson: (userId) => lockPerson(tx, companyId, userId),
    ownershipOf: (person) => ownershipOf(tx, companyId, person),
    lockRequest: (id) => lockLeaveRequest(tx, companyId, id),
    company: () => findCompany(tx, companyId),
    setCancelled: (before, reason) =>
      updateStatusIfCurrent(tx, { companyId, id: before.id, from: before.status }, { status: "cancelled", decisionNote: reason }),
    recordRemoved: (before, after) => recordLeaveChange(tx, { event: "cancelled", before, after, source: actor.source }),
    recarryIfLastYear: (facts) => recarryIfLastYear(tx, actor, facts),
    contacts: (ids) => activeContacts(tx, companyId, ids),
  };
}

