import "server-only";
import type { Actor } from "@/domain/actor";
import { remainingAfter, resolveAllowancePolicy, type RequestCost } from "@/domain/allowance-policy";
import { DomainError, isDomainError } from "@/domain/errors";
import { LEAVE_ADD_REFUSED_AUDIT_ACTION } from "@/domain/events";
import { isUuid } from "@/domain/ids";
import { personLabel } from "@/domain/person";
import { canAddLeaveFor, canCorrectLeaveFor, canSeeLeaveDetails, type PersonOwnership } from "@/domain/leave-permissions";
import { assertValidRange, normalizeNote } from "@/modules/leave/domain";
import { assertRemovableOn, assertTransition } from "@/modules/leave/domain";
import { todayInTimeZone } from "@/lib/dates";
import type { Executor } from "@/db/types";
import type { ServiceContext } from "@/server/context";
import { insertRequestDays } from "@/server/repositories/balances";
import { countRecentActions } from "@/server/repositories/audit-log";
import { recordAuditOnly } from "@/server/repositories/change-log";
import { findCompany, shareLockCompany } from "@/server/repositories/companies";
import { findDepartment } from "@/server/repositories/departments";
import { countRecentRequests, findLeaveRequest, insertLeaveRequest, lockLeaveRequest, type LeaveRequestRow, updateStatusIfCurrent } from "@/modules/leave/infrastructure/drizzle-leave-request.repository";
import { findLeaveTypeForAdmin } from "@/server/repositories/leave-types";
import { findPerson, lockPerson, type PersonRow } from "@/server/repositories/users";
import { assessLeaveRequest, draftRange, type LeaveDraft } from "@/server/services/balances";
import { activeContacts, recordLeaveChange, summarize } from "@/server/services/leave-changes";
import { SUBMIT_LIMIT, SUBMIT_WINDOW_MINUTES, type SubmitLeaveInput } from "@/modules/leave/application/leave-requests";
import { commitThenNotify, type Notification } from "@/server/services/notify";
import { recarryMemberLeaveType } from "@/server/services/rollover";

/**
 * The facts about `person` that decide who manages them ({@link PersonOwnership}):
 * their manager, and their department's manager (one read, when they have a department).
 */
async function ownershipOf(ex: Executor, companyId: string, person: Pick<PersonRow, "id" | "managerId" | "departmentId">): Promise<PersonOwnership> {
  const department = person.departmentId ? await findDepartment(ex, companyId, person.departmentId) : undefined;
  return { id: person.id, companyId, managerId: person.managerId, departmentManagerId: department?.managerId ?? null };
}

/**
 * Who `actor` would add time off for, and whether they may see that person's balance:
 * the person must be active, and `actor` an admin, their direct manager or their
 * department's manager ({@link canAddLeaveFor}). Read with `person` from the caller's executor, so submit
 * checks under its lock.
 */
async function checkAddFor(ex: Executor, actor: Actor, person: PersonRow | undefined) {
  if (!person?.isActive) throw new DomainError("not_found");
  const owned = await ownershipOf(ex, actor.companyId, person);
  if (!canAddLeaveFor(actor, owned)) throw new DomainError("forbidden");
  const company = await findCompany(ex, actor.companyId);
  if (!company) throw new DomainError("no_company");
  return { seesBalance: canSeeLeaveDetails(actor, owned, company.managersSeeDetails) };
}

/**
 * Runs {@link assessLeaveRequest} for `person`, hiding how many days they have left from
 * someone who may not see their balance (a manager, while the company keeps balances
 * from managers): a shortfall then says only that the days aren't there. Otherwise a
 * shortfall names the person, so its message reads "Ana only has…".
 */
async function assessFor(ex: Executor, actor: Actor, person: PersonRow, draft: LeaveDraft, seesBalance: boolean) {
  try {
    return await assessLeaveRequest(ex, { id: person.id, companyId: actor.companyId }, draft);
  } catch (err) {
    if (!isDomainError(err, "insufficient_balance")) throw err;
    if (!seesBalance || !err.details || !("year" in err.details)) throw new DomainError("insufficient_balance");
    throw new DomainError("insufficient_balance", undefined, { ...err.details, person: personLabel(person) });
  }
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
  if (!isUuid(userId)) throw new DomainError("not_found");
  const person = await findPerson(ctx.db, actor.companyId, userId);
  const { seesBalance } = await checkAddFor(ctx.db, actor, person);
  const assessment = seesBalance
    ? await assessFor(ctx.db, actor, person as PersonRow, draft, seesBalance)
    : await assessLeaveRequest(ctx.db, { id: userId, companyId: actor.companyId }, draft, { checkBalance: false });
  const years = assessment.charges.map(({ year, days, before }) => ({ year, days, remainingAfter: seesBalance ? remainingAfter(before, days) : null }));
  return { cost: { days: assessment.days, years }, personName: personLabel(person as PersonRow) };
}

/**
 * How many adds for one person, refused for want of days, someone who may not see their
 * balance gets in {@link REFUSED_ADD_WINDOW_MINUTES} before {@link addLeaveFor} stops
 * taking theirs for that person: enough to retry a mistyped date, too few to narrow a
 * balance down by halves.
 */
export const REFUSED_ADD_LIMIT = 3;
export const REFUSED_ADD_WINDOW_MINUTES = 24 * 60;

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
 * {@link REFUSED_ADD_LIMIT} of those in {@link REFUSED_ADD_WINDOW_MINUTES} every add of
 * theirs for that person is `rate_limited` until the window passes, before the balance
 * is looked at.
 *
 * @returns The stored request, `approved`, with `personName`: how a confirmation names them.
 * @throws DomainError as {@link assessLeaveRequest}, plus `not_found` (nobody active
 *   by that id in the company), `forbidden` (not an admin, their manager or their
 *   department's manager, or the actor themself) and `rate_limited` (as for the person's
 *   own submits, or past the refusals above).
 */
export async function addLeaveFor(
  ctx: ServiceContext,
  actor: Actor,
  userId: string,
  input: SubmitLeaveInput,
): Promise<LeaveRequestRow & { personName: string }> {
  const range = draftRange(input);
  assertValidRange(range);
  const note = normalizeNote(input.note);
  if (!isUuid(userId)) throw new DomainError("not_found");
  if (!isUuid(input.leaveTypeId)) throw new DomainError("leave_type_unavailable");

  const added = await commitThenNotify(ctx, actor.companyId, async (tx) => {
    // The order submit locks in: company (shared), then the member the leave is for.
    await shareLockCompany(tx, actor.companyId);
    const person = await lockPerson(tx, actor.companyId, userId);
    const { seesBalance } = await checkAddFor(tx, actor, person);
    const subject = person as PersonRow;
    if ((await countRecentRequests(tx, subject.id, SUBMIT_WINDOW_MINUTES)) >= SUBMIT_LIMIT) {
      throw new DomainError("rate_limited");
    }
    // Counted under the person's lock, so concurrent adds can't slip past the limit.
    const refusals = { companyId: actor.companyId, actorId: actor.id, subjectUserId: subject.id, actions: [LEAVE_ADD_REFUSED_AUDIT_ACTION] };
    if (!seesBalance && (await countRecentActions(tx, refusals, REFUSED_ADD_WINDOW_MINUTES)) >= REFUSED_ADD_LIMIT) {
      throw new DomainError("rate_limited");
    }

    let assessment;
    try {
      assessment = await assessFor(tx, actor, subject, input, seesBalance);
    } catch (err) {
      if (seesBalance || !isDomainError(err, "insufficient_balance")) throw err;
      // Committed (nothing else was written), then refused below.
      await recordAuditOnly(tx, {
        source: actor.source,
        audit: {
          companyId: actor.companyId,
          action: LEAVE_ADD_REFUSED_AUDIT_ACTION,
          entityType: "user",
          entityId: subject.id,
          subjectUserId: subject.id,
          before: null,
          after: { leaveTypeId: input.leaveTypeId, ...range },
        },
      });
      return { result: null, notify: [] };
    }
    const created = await insertLeaveRequest(tx, {
      companyId: actor.companyId,
      userId: subject.id,
      leaveTypeId: assessment.leaveType.id,
      ...assessment.range,
      days: assessment.days,
      note,
      status: "pending",
      approverId: actor.id,
    });
    await insertRequestDays(tx, created.id, assessment.charges);
    await recordLeaveChange(tx, { event: "requested", before: null, after: created, source: actor.source });

    assertTransition("pending", "approved");
    const approved = await updateStatusIfCurrent(
      tx,
      { companyId: actor.companyId, id: created.id, from: "pending" },
      { status: "approved", decidedAt: ctx.now() },
    );
    if (!approved) throw new DomainError("conflict");
    await recordLeaveChange(tx, { event: "approved", before: created, after: approved, source: actor.source });

    const contacts = await activeContacts(tx, actor.companyId, [subject.id, actor.id]);
    const them = contacts.get(subject.id);
    const me = contacts.get(actor.id);
    const mail: Notification[] = [];
    if (them) {
      mail.push({
        type: "leave.added",
        to: them.email,
        data: {
          requestId: approved.id,
          recipientName: them.name,
          leave: summarize(approved, them, assessment.leaveType.name),
          addedByName: me ? personLabel(me) : "",
          link: `${ctx.appUrl}/`,
        },
      });
    }
    return { result: { ...approved, personName: personLabel(subject) }, notify: mail };
  });
  if (!added) throw new DomainError("insufficient_balance");
  return added;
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
 * @throws DomainError `invalid_input` (no reason, or one over the note limit), `not_found`,
 *   `forbidden` (not an admin or their manager, or their own leave), `invalid_transition`
 *   (not approved), `past_year_closed`, or `conflict` when it changed concurrently.
 */
export async function removeLeaveFor(ctx: ServiceContext, actor: Actor, requestId: string, reason: string): Promise<LeaveRequestRow> {
  const why = normalizeNote(reason, "reason");
  if (!why) throw new DomainError("invalid_input", "Say why it's being removed.", { field: "reason" });
  if (!isUuid(requestId)) throw new DomainError("not_found");

  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    // Whose it is, unlocked; then the person, then the request: the order a manager change locks
    // in (person, then their requests), so the two can never deadlock. The person stays locked,
    // so an admin moving them to another manager can't land between the check and the change.
    const owner = await findLeaveRequest(tx, actor.companyId, requestId);
    if (!owner) throw new DomainError("not_found");
    const person = await lockPerson(tx, actor.companyId, owner.userId);
    if (!person || !canCorrectLeaveFor(actor, await ownershipOf(tx, actor.companyId, person))) {
      throw new DomainError("forbidden");
    }
    const before = await lockLeaveRequest(tx, actor.companyId, requestId);
    if (!before || before.userId !== person.id) throw new DomainError("not_found");
    const company = await findCompany(tx, actor.companyId);
    if (!company) throw new DomainError("no_company");
    const today = todayInTimeZone(company.timezone, ctx.now());
    assertRemovableOn(before, today);

    const after = await updateStatusIfCurrent(
      tx,
      { companyId: actor.companyId, id: before.id, from: before.status },
      { status: "cancelled", decisionNote: why },
    );
    if (!after) throw new DomainError("conflict");
    await recordLeaveChange(tx, { event: "cancelled", before, after, source: actor.source });

    // Leave that began last year gives last year's days back too: re-carry them into this
    // year now, as the rollover would, rather than at its next nightly run.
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

    const contacts = await activeContacts(tx, actor.companyId, [after.userId, actor.id]);
    const them = contacts.get(after.userId);
    const me = contacts.get(actor.id);
    const mail: Notification[] = [];
    if (them) {
      mail.push({
        type: "leave.removed",
        to: them.email,
        data: {
          requestId: after.id,
          recipientName: them.name,
          leave: summarize(after, them, leaveType?.name ?? "Time off"),
          removedByName: me ? personLabel(me) : "",
          reason: why,
          link: `${ctx.appUrl}/requests`,
        },
      });
    }
    return { result: after, notify: mail };
  });
}

