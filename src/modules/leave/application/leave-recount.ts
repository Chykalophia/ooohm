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
import { type AllowancePolicy, addDays, resolveAllowancePolicy } from "@/modules/balances/domain";
import { CHANGE_PROCESSES, through } from "@/domain/change-source";
import { DomainError } from "@/domain/errors";
import { applyCalendarChange, sameSplit, type YearDays } from "@/modules/leave/domain";
import { personLabel } from "@/modules/people/domain";
import { yearInTimeZone } from "@/lib/dates";
import { formatDays, type RecountCause } from "@/lib/format";
import type { ServiceContext } from "@/server/context";
import { listAllowances, listRequestDays, replaceRequestDays, sumBookedDays } from "@/modules/balances/read-model";
import { findCompanySettings, listHolidayDates } from "@/modules/calendar/read-model";
import { type LeaveRequestRow, lockActiveRequestsOnDates, updateRequestDays } from "@/modules/leave/infrastructure/drizzle-leave-request.repository";
import { listLeaveTypesWithAllowance } from "@/modules/organisation/read-model";
import { findContacts } from "@/modules/people/read-model";
import { allowanceYearsFor, balanceInputs, loadAllowanceDefaults } from "@/modules/balances";
import { recordRecount, summarize } from "@/modules/audit/recording";
import type { Notification } from "@/modules/notifications";

/** A company holiday as a recount describes it. */
export interface HolidayFact {
  date: string;
  name: string;
}

/**
 * What changed in the company calendar. Holidays are already added or deleted, and the
 * working days already saved, when {@link recountLeave} runs.
 */
export type CalendarChange =
  | { kind: "holidays"; added: readonly HolidayFact[]; removed: readonly HolidayFact[] }
  | { kind: "working_days"; previous: readonly number[] };

/** A balance a recount pushed below zero. */
export interface OverdrawnBalance {
  userId: string;
  leaveTypeId: string;
  personName: string;
  leaveTypeName: string;
  year: number;
  /** Days over, positive. */
  over: number;
}

/** What a recount changed, for the admin's confirmation. */
export interface RecountOutcome {
  /** Requests whose count changed. */
  recounted: number;
  /** Of those, how many now fall entirely on non-working days and cost nothing. */
  nowFree: number;
  /** Balances the recount left below zero. */
  overdrawn: OverdrawnBalance[];
}

export const NOTHING_RECOUNTED: RecountOutcome = { recounted: 0, nowFree: 0, overdrawn: [] };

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
  const settings = await findCompanySettings(tx, actor.companyId);
  if (!settings) throw new DomainError("no_company");
  const policy = resolveAllowancePolicy(settings.allowancePolicy);
  const firstOpenYear = yearInTimeZone(settings.timezone, ctx.now());
  const openFrom = `${firstOpenYear}-01-01`;

  // Holiday changes touch only requests on those dates (in open years); working days touch every open request.
  const dates = change.kind === "holidays" ? [...change.added, ...change.removed].map((h) => h.date).filter((d) => d >= openFrom) : null;
  if (dates?.length === 0) return { outcome: NOTHING_RECOUNTED, notify: [] };
  const touched = await lockActiveRequestsOnDates(tx, actor.companyId, dates ?? { from: openFrom });
  if (touched.length === 0) return { outcome: NOTHING_RECOUNTED, notify: [] };

  const window = {
    from: touched.reduce((min, r) => (r.startDate < min ? r.startDate : min), touched[0]!.startDate),
    to: touched.reduce((max, r) => (r.endDate > max ? r.endDate : max), touched[0]!.endDate),
  };
  const [holidays, stored, types] = await Promise.all([
    listHolidayDates(tx, actor.companyId, window.from, window.to),
    listRequestDays(tx, touched.map((r) => r.id)),
    listLeaveTypesWithAllowance(tx, actor.companyId),
  ]);
  const now = { workingDays: settings.workingDays, holidays };
  const then = calendarBefore(change, now);
  const source = through(actor.source, change.kind === "holidays" ? CHANGE_PROCESSES.holidayChange : CHANGE_PROCESSES.workingDaysChange);

  const changed = await applyRecounts(tx, actor, { touched, stored, policy, then, now, firstOpenYear, source });
  if (changed.length === 0) return { outcome: NOTHING_RECOUNTED, notify: [] };

  const typeById = new Map(types.map((t) => [t.id, t]));
  // Everyone affected, for names; only active people are emailed.
  const people = new Map(
    (await findContacts(tx, actor.companyId, [...new Set(changed.map((c) => c.after.userId))])).map((p) => [p.id, p]),
  );
  const overdrawn = await findOverdrawn(tx, actor.companyId, policy, typeById, changed, people);

  const notify = recountNotifications(ctx, change, changed, typeById, people, overdrawn);

  return {
    outcome: { recounted: changed.length, nowFree: changed.filter((c) => c.after.days === 0).length, overdrawn },
    notify,
  };
}

type Calendar = { workingDays: readonly number[]; holidays: readonly string[] };
type ChangedRequest = { before: LeaveRequestRow; after: LeaveRequestRow; grew: YearDays[] };

/** Recounts each touched request under both calendars and saves the ones whose split moved. */
async function applyRecounts(
  tx: Transaction,
  actor: Actor,
  input: {
    touched: readonly LeaveRequestRow[];
    stored: Map<string, YearDays[]>;
    policy: AllowancePolicy;
    then: Calendar;
    now: Calendar;
    firstOpenYear: number;
    source: Actor["source"];
  },
): Promise<ChangedRequest[]> {
  const { touched, stored, policy, then, now, firstOpenYear, source } = input;
  const changed: ChangedRequest[] = [];
  for (const row of touched) {
    const kept = stored.get(row.id) ?? [];
    const next = applyCalendarChange(kept, policy.periodsFor(row, then), policy.periodsFor(row, now), firstOpenYear);
    if (sameSplit(kept, next)) continue;
    await replaceRequestDays(tx, row.id, next);
    const after = await updateRequestDays(tx, actor.companyId, row.id, addDays(...next.map((y) => y.days)));
    await recordRecount(tx, { before: row, after, source });
    changed.push({ before: row, after, grew: next.filter((y) => y.days > (kept.find((k) => k.year === y.year)?.days ?? 0)) });
  }
  return changed;
}

/** The "your leave was recounted" emails: active people whose total changed or who are now over a balance. */
function recountNotifications(
  ctx: ServiceContext,
  change: CalendarChange,
  changed: readonly ChangedRequest[],
  typeById: Map<string, { name: string }>,
  people: Map<string, { name: string; email: string; isActive: boolean }>,
  overdrawn: readonly OverdrawnBalance[],
): Notification[] {
  const notify: Notification[] = [];
  for (const { before, after, grew } of changed) {
    const person = people.get(after.userId);
    if (!person?.isActive) continue;
    const typeName = typeById.get(after.leaveTypeId)?.name ?? "Leave";
    // Every year this request grew into that is now over: a request across New Year can
    // overdraw both.
    const overs = overdrawn.filter(
      (o) => o.userId === after.userId && o.leaveTypeId === after.leaveTypeId && grew.some((g) => g.year === o.year),
    );
    // A move between years alone (same total) changes no one's plans, unless it leaves
    // them over a balance: then they hear it, as the admin does.
    if (after.days === before.days && overs.length === 0) continue;
    notify.push({
      type: "leave.recounted",
      to: person.email,
      data: {
        requestId: after.id,
        recipientName: person.name,
        leave: summarize(after, person, typeName),
        previousDays: before.days,
        cause: causeFor(change, after),
        overdrawn: overs.length > 0 ? overs.map((o) => `${formatDays(o.over)} over your ${typeName} balance for ${o.year}`).join(" and ") : null,
        link: `${ctx.appUrl}/`,
      },
    });
  }
  return notify;
}

/** The calendar as it was before `change`, given the one in force now. */
function calendarBefore(
  change: CalendarChange,
  now: { workingDays: readonly number[]; holidays: readonly string[] },
): { workingDays: readonly number[]; holidays: readonly string[] } {
  if (change.kind === "working_days") return { workingDays: change.previous, holidays: now.holidays };
  const added = new Set(change.added.map((h) => h.date));
  return {
    workingDays: now.workingDays,
    holidays: [...now.holidays.filter((d) => !added.has(d)), ...change.removed.map((h) => h.date)],
  };
}

/** The part of `change` that falls on one request's dates, for its email. */
function causeFor(change: CalendarChange, request: { startDate: string; endDate: string }): RecountCause {
  if (change.kind === "working_days") return { kind: "working_days" };
  const within = (h: HolidayFact) => request.startDate <= h.date && h.date <= request.endDate;
  return { kind: "holidays", added: change.added.filter(within), removed: change.removed.filter(within) };
}

/**
 * The tracked balances, among the years a recount charged more, that are now below
 * zero. Four queries at most (allowance rows, booked days, allowance rules and
 * where the people sit) for all of them.
 */
async function findOverdrawn(
  tx: Transaction,
  companyId: string,
  policy: AllowancePolicy,
  typeById: Map<string, Awaited<ReturnType<typeof listLeaveTypesWithAllowance>>[number]>,
  changed: readonly { after: LeaveRequestRow; grew: readonly YearDays[] }[],
  people: Map<string, { name: string; email: string }>,
): Promise<OverdrawnBalance[]> {
  const keys = new Map<string, { userId: string; leaveTypeId: string; year: number }>();
  for (const { after, grew } of changed) {
    for (const { year } of grew) keys.set(`${after.userId}|${after.leaveTypeId}|${year}`, { userId: after.userId, leaveTypeId: after.leaveTypeId, year });
  }
  if (keys.size === 0) return [];
  const all = [...keys.values()];
  const scope = {
    userIds: [...new Set(all.map((k) => k.userId))],
    leaveTypeIds: [...new Set(all.map((k) => k.leaveTypeId))],
  };
  const years = [...new Set(all.map((k) => k.year))];
  const [allowanceRows, bookedRows, defaults] = await Promise.all([
    listAllowances(tx, { ...scope, years: allowanceYearsFor(years) }),
    sumBookedDays(tx, { ...scope, years }),
    loadAllowanceDefaults(tx, companyId, scope.userIds),
  ]);
  const inputs = balanceInputs(allowanceRows, bookedRows, defaults);

  const overdrawn: OverdrawnBalance[] = [];
  for (const { userId, leaveTypeId, year } of all) {
    const type = typeById.get(leaveTypeId);
    if (!type) continue;
    const balance = inputs.balance(policy, type, userId, year);
    if (!balance.tracked || balance.remaining >= 0) continue;
    const person = people.get(userId);
    overdrawn.push({
      userId,
      leaveTypeId,
      personName: person ? personLabel(person) : "Someone",
      leaveTypeName: type.name,
      year,
      over: -balance.remaining,
    });
  }
  return overdrawn;
}
