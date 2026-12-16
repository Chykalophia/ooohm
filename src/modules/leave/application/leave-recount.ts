import "server-only";
/**
 * Recounting submitted leave after the company calendar changed.
 *
 * A request stores what it cost when it was submitted (`leave_requests.days` and the
 * per-year split in `leave_request_days`). When an admin adds or deletes a company
 * holiday, or changes the working days, the pending and approved requests on the
 * affected dates are recounted, so nobody pays for a day that is now a holiday, or
 * gets one free that no longer is.
 *
 * - Only what the change itself makes different is applied ({@link applyCalendarChange}):
 *   each request is counted with the calendar before and after, and its stored split
 *   moves by the difference. An earlier correction to the split is never undone, and the
 *   email names only this change.
 * - Only years still open are recounted. Years before the current one (in the company's
 *   time zone) keep their stored days: their balances are settled and carried over, and
 *   a past year is corrected with a balance adjustment instead.
 * - A request that now falls entirely on non-working days is kept, at 0 days, rather than
 *   cancelled. Nothing comes off the balance, the person can still cancel it, and undoing
 *   the change (deleting the holiday again, re-ticking the day) restores its count. So a
 *   mistaken change never destroys anyone's leave.
 * - A request that now costs more is kept even if it overdraws the balance, because the
 *   time was already booked. The admin is told who is over, and so is the person.
 *
 * Each change is recorded as the admin's, through `holiday_change` or
 * `working_days_change` (`leave_request.recounted` / `leave.recounted`), and the
 * requester is emailed after commit, once per request whose total changed.
 *
 * The caller holds `lockCompany` for the whole transaction. Leave submits hold the same
 * row `FOR SHARE` (`shareLockCompany`) while counting, so no request counted with the old
 * calendar can commit unseen while a recount runs.
 */
import type { Transaction } from "@/db/types";
import type { Actor } from "@/domain/actor";
import type { ServiceContext } from "@/server/context";
import { listAllowances, listRequestDays, replaceRequestDays, sumBookedDays } from "@/modules/balances/read-model";
import { findCompanySettings, listHolidayDates } from "@/modules/calendar/read-model";
import { type LeaveRequestRow, lockActiveRequestsOnDates, updateRequestDays } from "@/modules/leave/infrastructure/drizzle-leave-request.repository";
import { listLeaveTypesWithAllowance } from "@/modules/organisation/read-model";
import { findContacts } from "@/modules/people/read-model";
import { loadAllowanceDefaults } from "@/modules/balances";
import { recordRecount } from "@/modules/audit/recording";
import type { Notification } from "@/modules/notifications";
import { type CalendarChange, type RecountOutcome, type RecountPorts, recountCore } from "@/modules/leave/application/recount-leave-core";

export {
  type CalendarChange,
  type HolidayFact,
  NOTHING_RECOUNTED,
  type OverdrawnBalance,
  type RecountOutcome,
} from "@/modules/leave/application/recount-leave-core";

/**
 * Recounts the company's pending and approved requests touched by `change`, inside `tx`
 * (see the module docblock for the rules).
 *
 * @returns What changed, and the emails to send once `tx` commits (pass them to `commitThenNotify`).
 * @throws DomainError `no_company`, or `policy_unavailable` when the company's
 *   allowance policy is unknown.
 */
export async function recountLeave(
  tx: Transaction,
  ctx: ServiceContext,
  actor: Actor,
  change: CalendarChange,
): Promise<{ outcome: RecountOutcome; notify: Notification[] }> {
  return recountCore(recountPortsFor(tx, actor), { actor, now: ctx.now(), appUrl: ctx.appUrl }, change);
}

/** {@link RecountPorts} over the caller's open transaction. */
function recountPortsFor(tx: Transaction, actor: Actor): RecountPorts<LeaveRequestRow> {
  const { companyId } = actor;
  return {
    companySettings: () => findCompanySettings(tx, companyId),
    lockActiveRequests: (on) => lockActiveRequestsOnDates(tx, companyId, on),
    holidayDates: (from, to) => listHolidayDates(tx, companyId, from, to),
    storedSplits: (ids) => listRequestDays(tx, ids),
    leaveTypes: () => listLeaveTypesWithAllowance(tx, companyId),
    replaceSplit: (id, split) => replaceRequestDays(tx, id, split),
    setDays: (id, days) => updateRequestDays(tx, companyId, id, days),
    recordRecount: (before, after, source) => recordRecount(tx, { before, after, source }),
    contacts: (ids) => findContacts(tx, companyId, ids),
    balanceRows: async ({ userIds, leaveTypeIds, allowanceYears, bookedYears }) => {
      const [allowances, booked, defaults] = await Promise.all([
        listAllowances(tx, { userIds, leaveTypeIds, years: allowanceYears }),
        sumBookedDays(tx, { userIds, leaveTypeIds, years: bookedYears }),
        loadAllowanceDefaults(tx, companyId, userIds),
      ]);
      return { allowances, booked, defaults };
    },
  };
}
