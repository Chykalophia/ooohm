import "server-only";
import type { Actor } from "@/domain/actor";
import { CHANGE_PROCESSES, through } from "@/domain/change-source";
import { DomainError } from "@/domain/errors";
import { yearInTimeZone } from "@/lib/dates";
import { formatDays, type RecountCause } from "@/lib/format";
import { summarize } from "@/modules/audit/recording";
import { type AllowanceDefaults, allowanceYearsFor, balanceInputs } from "@/modules/balances";
import { type AllowancePolicy, addDays, type BookedDays, type LeaveTypeAllowanceSettings, resolveAllowancePolicy } from "@/modules/balances/domain";
import type { StoredAllowance } from "@/modules/balances/ports";
import { applyCalendarChange, sameSplit, type YearDays } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import type { Notification } from "@/modules/notifications";
import { personLabel } from "@/modules/people/domain";

/** A company holiday as a recount describes it. */
export interface HolidayFact {
  date: string;
  name: string;
}

/**
 * What changed in the company calendar. Holidays are already added or deleted, and the
 * working days already saved, when `recountLeave` runs.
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

/** A leave type as a recount reads it: its name, for emails, and its allowance settings, for balances. */
export type RecountLeaveType = LeaveTypeAllowanceSettings & { id: string; name: string };

/** Approved and pending days of one person, leave type and year. */
export type BookedRow = { userId: string; leaveTypeId: string; year: number } & BookedDays;

/**
 * What recounting asks of the world, one question per method (see `CancelLeavePorts` for
 * the pattern). `recountLeave` supplies the Drizzle versions over the caller's transaction;
 * `tests/support/recount-world.ts` supplies a fake. `R` is whatever the store returns for a
 * request, so the audit row can take the full row.
 */
export interface RecountPorts<R extends StoredLeaveRequest = StoredLeaveRequest> {
  companySettings(): Promise<{ timezone: string; workingDays: readonly number[]; allowancePolicy: string } | undefined>;
  /**
   * The company's pending and approved requests that touch any of `dates`, or that end on or
   * after `from`; held for update until the unit of work ends.
   */
  lockActiveRequests(on: readonly string[] | { from: string }): Promise<R[]>;
  /** The company's holiday dates in `[from, to]`, both ends included. */
  holidayDates(from: string, to: string): Promise<string[]>;
  /** The stored per-year split of each request, by id. */
  storedSplits(requestIds: readonly string[]): Promise<Map<string, YearDays[]>>;
  /** The company's leave types, archived or not. */
  leaveTypes(): Promise<RecountLeaveType[]>;
  replaceSplit(requestId: string, split: readonly YearDays[]): Promise<void>;
  /** Sets the request's total days; returns it as it is now. */
  setDays(requestId: string, days: number): Promise<R>;
  /** Writes the audit row and the `leave.recounted` event. */
  recordRecount(before: R, after: R, source: Actor["source"]): Promise<void>;
  /** People of the company by id, active or not. */
  contacts(ids: readonly string[]): Promise<{ id: string; name: string; email: string; isActive: boolean }[]>;
  /**
   * What the balances of `userIds` and `leaveTypeIds` are made of: their allowance rows of
   * `allowanceYears` (with the latest earlier row of each), the days booked in `bookedYears`,
   * and the people's allowance defaults.
   */
  balanceRows(scope: {
    userIds: readonly string[];
    leaveTypeIds: readonly string[];
    allowanceYears: readonly number[];
    bookedYears: readonly number[];
  }): Promise<{ allowances: StoredAllowance[]; booked: BookedRow[]; defaults: AllowanceDefaults }>;
}

type Calendar = { workingDays: readonly number[]; holidays: readonly string[] };
type ChangedRequest<R> = { before: R; after: R; grew: YearDays[] };
type Person = { name: string; email: string; isActive: boolean };

/**
 * Recounts the company's pending and approved requests touched by `change` (see
 * `leave-recount.ts` for the rules), and says whom to email. Pure of any database or clock:
 * everything arrives through `ports` and `env`.
 *
 * @throws DomainError `no_company`, or `policy_unavailable` when the company's allowance
 *   policy is unknown.
 */
export async function recountCore<R extends StoredLeaveRequest>(
  ports: RecountPorts<R>,
  env: { actor: Actor; now: Date; appUrl: string },
  change: CalendarChange,
): Promise<{ outcome: RecountOutcome; notify: Notification[] }> {
  const settings = await ports.companySettings();
  if (!settings) throw new DomainError("no_company");
  const policy = resolveAllowancePolicy(settings.allowancePolicy);
  const firstOpenYear = yearInTimeZone(settings.timezone, env.now);
  const openFrom = `${firstOpenYear}-01-01`;

  // Holiday changes touch only requests on those dates (in open years); working days touch every open request.
  const dates = change.kind === "holidays" ? [...change.added, ...change.removed].map((h) => h.date).filter((d) => d >= openFrom) : null;
  if (dates?.length === 0) return { outcome: NOTHING_RECOUNTED, notify: [] };
  const touched = await ports.lockActiveRequests(dates ?? { from: openFrom });
  if (touched.length === 0) return { outcome: NOTHING_RECOUNTED, notify: [] };

  const window = {
    from: touched.reduce((min, r) => (r.startDate < min ? r.startDate : min), touched[0]!.startDate),
    to: touched.reduce((max, r) => (r.endDate > max ? r.endDate : max), touched[0]!.endDate),
  };
  const [holidays, stored, types] = await Promise.all([
    ports.holidayDates(window.from, window.to),
    ports.storedSplits(touched.map((r) => r.id)),
    ports.leaveTypes(),
  ]);
  const now = { workingDays: settings.workingDays, holidays };
  const then = calendarBefore(change, now);
  const source = through(env.actor.source, change.kind === "holidays" ? CHANGE_PROCESSES.holidayChange : CHANGE_PROCESSES.workingDaysChange);

  const changed = await applyRecounts(ports, { touched, stored, policy, then, now, firstOpenYear, source });
  if (changed.length === 0) return { outcome: NOTHING_RECOUNTED, notify: [] };

  const typeById = new Map(types.map((t) => [t.id, t]));
  // Everyone affected, for names; only active people are emailed.
  const people = new Map((await ports.contacts([...new Set(changed.map((c) => c.after.userId))])).map((p) => [p.id, p]));
  const overdrawn = await findOverdrawn(ports, policy, typeById, changed, people);

  const notify = recountNotifications(env.appUrl, change, changed, typeById, people, overdrawn);

  return {
    outcome: { recounted: changed.length, nowFree: changed.filter((c) => c.after.days === 0).length, overdrawn },
    notify,
  };
}

/** Recounts each touched request under both calendars and saves the ones whose split moved. */
async function applyRecounts<R extends StoredLeaveRequest>(
  ports: RecountPorts<R>,
  input: {
    touched: readonly R[];
    stored: Map<string, YearDays[]>;
    policy: AllowancePolicy;
    then: Calendar;
    now: Calendar;
    firstOpenYear: number;
    source: Actor["source"];
  },
): Promise<ChangedRequest<R>[]> {
  const { touched, stored, policy, then, now, firstOpenYear, source } = input;
  const changed: ChangedRequest<R>[] = [];
  for (const row of touched) {
    const kept = stored.get(row.id) ?? [];
    const next = applyCalendarChange(kept, policy.periodsFor(row, then), policy.periodsFor(row, now), firstOpenYear);
    if (sameSplit(kept, next)) continue;
    await ports.replaceSplit(row.id, next);
    const after = await ports.setDays(row.id, addDays(...next.map((y) => y.days)));
    await ports.recordRecount(row, after, source);
    changed.push({ before: row, after, grew: next.filter((y) => y.days > (kept.find((k) => k.year === y.year)?.days ?? 0)) });
  }
  return changed;
}

/** The "your leave was recounted" emails: active people whose total changed or who are now over a balance. */
function recountNotifications<R extends StoredLeaveRequest>(
  appUrl: string,
  change: CalendarChange,
  changed: readonly ChangedRequest<R>[],
  typeById: Map<string, { name: string }>,
  people: Map<string, Person>,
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
        link: `${appUrl}/`,
      },
    });
  }
  return notify;
}

/** The calendar as it was before `change`, given the one in force now. */
function calendarBefore(change: CalendarChange, now: Calendar): Calendar {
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
 * zero. One read of the balance rows (allowance rows, booked days, allowance rules and
 * where the people sit) for all of them.
 */
async function findOverdrawn<R extends StoredLeaveRequest>(
  ports: RecountPorts<R>,
  policy: AllowancePolicy,
  typeById: Map<string, RecountLeaveType>,
  changed: readonly { after: R; grew: readonly YearDays[] }[],
  people: Map<string, Person>,
): Promise<OverdrawnBalance[]> {
  const keys = new Map<string, { userId: string; leaveTypeId: string; year: number }>();
  for (const { after, grew } of changed) {
    for (const { year } of grew) keys.set(`${after.userId}|${after.leaveTypeId}|${year}`, { userId: after.userId, leaveTypeId: after.leaveTypeId, year });
  }
  if (keys.size === 0) return [];
  const all = [...keys.values()];
  const years = [...new Set(all.map((k) => k.year))];
  const rows = await ports.balanceRows({
    userIds: [...new Set(all.map((k) => k.userId))],
    leaveTypeIds: [...new Set(all.map((k) => k.leaveTypeId))],
    allowanceYears: allowanceYearsFor(years),
    bookedYears: years,
  });
  const inputs = balanceInputs(rows.allowances, rows.booked, rows.defaults);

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
