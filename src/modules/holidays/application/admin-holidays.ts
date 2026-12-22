import "server-only";
/**
 * Admin use cases for company holidays: list a year, add one day or a run of days (an
 * end-of-year shutdown), rename, delete, and add the US federal holidays for a year in
 * one step.
 *
 * A holiday is stored one row per day, so day counting, the calendar and the API never
 * see ranges. A run added together shares one name; the admin screen shows back-to-back
 * days with one name as one entry ({@link groupHolidays}) and renames or deletes them
 * together, by their ids.
 *
 * Adding or deleting a holiday recounts the pending and approved requests on that date
 * in years still open ({@link recountLeave}): a request that falls on a new holiday
 * costs a day less, one on a deleted holiday a day more, and the people affected are
 * emailed. Past years keep their counts, so a settled balance never moves. Renaming
 * changes no count.
 */
import type { Transaction } from "@/db/types";
import type { Actor } from "@/domain/actor";
import { assertCanAdminister } from "@/domain/admin-permissions";
import { DomainError } from "@/domain/errors";
import { ADMIN_EVENT_TYPES, type AdminEventType, type HolidayEventPayload, type Unattributed } from "@/domain/events";
import { assertHolidayDate, holidayRangeDates, isHolidayYear, normalizeHolidayName, usFederalHolidays } from "@/modules/holidays/domain/holidays";
import { isUuid } from "@/domain/ids";
import { yearInTimeZone } from "@/lib/dates";
import type { ServiceContext } from "@/server/context";
import { findCompany, lockCompany } from "@/modules/organisation/read-model";
import { isUniqueViolation } from "@/db/errors";
import {
  deleteHolidays as deleteHolidayRows,
  findHolidays,
  type HolidayRow,
  insertHolidays,
  listHolidayRows,
  renameHolidays as renameHolidayRows,
} from "@/modules/holidays/infrastructure/drizzle-holidays.repository";
import { assertActiveAdmin, recordAdminChange } from "@/modules/audit/recording";
import { type HolidayFact, type RecountOutcome, recountLeave } from "@/modules/leave";
import { commitThenNotify, inTransaction } from "@/modules/notifications";
import { withCompany } from "@/server/tenant";
import { attempt, type ServiceResult } from "@/shared/lib/result";
import type { HolidayDto } from "@/modules/holidays/application/dto";

const toHolidayDto = (row: HolidayRow): HolidayDto => ({ id: row.id, date: row.date, name: row.name });

function payload(row: HolidayRow): Unattributed<HolidayEventPayload> {
  return { holidayId: row.id, date: row.date, name: row.name };
}

/** A created holiday has no `before`; a deleted one has no `after`. */
type HolidayChange = { before: null; after: HolidayRow } | { before: HolidayRow; after: HolidayRow | null };

async function record(tx: Transaction, actor: Actor, type: AdminEventType, change: HolidayChange) {
  const { before, after } = change;
  // The holiday as it is now, or as it was when deleted.
  const row = change.before === null ? change.after : (change.after ?? change.before);
  await recordAdminChange(tx, actor, {
    type,
    entityType: "holiday",
    entityId: row.id,
    before: before ? { date: before.date, name: before.name } : null,
    after: after ? { date: after.date, name: after.name } : null,
    payload: payload(row),
  });
}

/** @throws DomainError `invalid_input` for a year outside the supported range. */
function assertYear(year: number): void {
  if (!isHolidayYear(year)) throw new DomainError("invalid_input", "That year isn't available.");
}

/**
 * The company's holidays in `year` (default: the current year in the company's time
 * zone), by date.
 *
 * @throws DomainError `forbidden`, `no_company` or `invalid_input`.
 */
export async function listHolidaysForAdmin(ctx: ServiceContext, actor: Actor, year?: number): Promise<{ year: number; holidays: HolidayDto[] }> {
  return withCompany(ctx, actor.companyId, async (ctx) => {
    assertCanAdminister(actor);
    let shown = year;
    if (shown === undefined) {
      const company = await findCompany(ctx.db, actor.companyId);
      if (!company) throw new DomainError("no_company");
      shown = yearInTimeZone(company.timezone, ctx.now());
    }
    assertYear(shown);
    const rows = await listHolidayRows(ctx.db, actor.companyId, `${shown}-01-01`, `${shown}-12-31`);
    return { year: shown, holidays: rows.map(toHolidayDto) };
  });
}

/** Locks the company for a change that recounts several people's leave, and checks the admin. */
async function beginCalendarChange(tx: Transaction, actor: Actor): Promise<void> {
  if (!(await lockCompany(tx, actor.companyId))) throw new DomainError("no_company");
  await assertActiveAdmin(tx, actor);
}

const fact = (row: HolidayRow): HolidayFact => ({ date: row.date, name: row.name });

/**
 * Adds a holiday and recounts the requests on its date.
 *
 * Refused (as an `err`) with `forbidden`, `invalid_input`, `already_exists` (a holiday on
 * that date), or as {@link recountLeave}.
 */
export function addHoliday(
  ctx: ServiceContext,
  actor: Actor,
  input: { date: string; name: string },
): Promise<ServiceResult<{ holiday: HolidayDto; recount: RecountOutcome }>> {
  return attempt(() => addOneHoliday(ctx, actor, input));
}

async function addOneHoliday(
  ctx: ServiceContext,
  actor: Actor,
  input: { date: string; name: string },
): Promise<{ holiday: HolidayDto; recount: RecountOutcome }> {
  assertCanAdminister(actor);
  assertHolidayDate(input.date);
  assertYear(Number(input.date.slice(0, 4)));
  const name = normalizeHolidayName(input.name);
  try {
    return await commitThenNotify(ctx, actor.companyId, async (tx) => {
      await beginCalendarChange(tx, actor);
      const [row] = await insertHolidays(tx, actor.companyId, [{ date: input.date, name }]);
      if (!row) throw new DomainError("already_exists");
      await record(tx, actor, ADMIN_EVENT_TYPES.holidayCreated, { before: null, after: row });
      const { outcome, notify } = await recountLeave(tx, ctx, actor, { kind: "holidays", added: [fact(row)], removed: [] });
      return { result: { holiday: toHolidayDto(row), recount: outcome }, notify };
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new DomainError("already_exists");
    throw err;
  }
}

/**
 * Adds one holiday on every day from `startDate` to `endDate` (weekends included), all
 * named alike, and recounts the requests on them once, together. Days that already
 * have a holiday keep theirs and are skipped. Each added day is audited and gets its
 * own `holiday.created` event, exactly as if it had been added alone.
 *
 * @returns The days added and the dates skipped. Refused (as an `err`) with `forbidden`,
 *   `invalid_input` (bad dates, end before start, a run too long, or a year out of
 *   range), `already_exists` (every day already has a holiday), or as {@link recountLeave}.
 */
export function addHolidayRange(
  ctx: ServiceContext,
  actor: Actor,
  input: { startDate: string; endDate: string; name: string },
): Promise<ServiceResult<{ added: HolidayDto[]; skipped: string[]; recount: RecountOutcome }>> {
  return attempt(() => addHolidayRun(ctx, actor, input));
}

async function addHolidayRun(
  ctx: ServiceContext,
  actor: Actor,
  input: { startDate: string; endDate: string; name: string },
): Promise<{ added: HolidayDto[]; skipped: string[]; recount: RecountOutcome }> {
  assertCanAdminister(actor);
  const dates = holidayRangeDates(input.startDate, input.endDate);
  assertYear(Number(input.startDate.slice(0, 4)));
  assertYear(Number(input.endDate.slice(0, 4)));
  const name = normalizeHolidayName(input.name);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    await beginCalendarChange(tx, actor);
    const added = await insertHolidays(
      tx,
      actor.companyId,
      dates.map((date) => ({ date, name })),
    );
    if (added.length === 0) throw new DomainError("already_exists", "Every one of those days already has a holiday.");
    for (const row of added) await record(tx, actor, ADMIN_EVENT_TYPES.holidayCreated, { before: null, after: row });
    const taken = new Set(added.map((row) => row.date));
    const skipped = dates.filter((date) => !taken.has(date));
    const { outcome, notify } = await recountLeave(tx, ctx, actor, { kind: "holidays", added: added.map(fact), removed: [] });
    return { result: { added: added.map(toHolidayDto), skipped, recount: outcome }, notify };
  });
}

/**
 * Adds every US federal holiday observed in `year` that falls on a date without a
 * holiday yet; dates already taken keep theirs. Each added holiday is audited, and the
 * requests on their dates are recounted once, together.
 *
 * @returns The holidays added (none when all were there already) and the recount.
 *   Refused (as an `err`) with `forbidden`, `invalid_input`, or as {@link recountLeave}.
 */
export function addUsFederalHolidays(
  ctx: ServiceContext,
  actor: Actor,
  year: number,
): Promise<ServiceResult<{ added: HolidayDto[]; recount: RecountOutcome }>> {
  return attempt(() => addFederalHolidays(ctx, actor, year));
}

async function addFederalHolidays(
  ctx: ServiceContext,
  actor: Actor,
  year: number,
): Promise<{ added: HolidayDto[]; recount: RecountOutcome }> {
  assertCanAdminister(actor);
  assertYear(year);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    await beginCalendarChange(tx, actor);
    const added = await insertHolidays(tx, actor.companyId, usFederalHolidays(year));
    for (const row of added) await record(tx, actor, ADMIN_EVENT_TYPES.holidayCreated, { before: null, after: row });
    const { outcome, notify } = await recountLeave(tx, ctx, actor, { kind: "holidays", added: added.map(fact), removed: [] });
    return { result: { added: added.map(toHolidayDto), recount: outcome }, notify };
  });
}

/** The ids an admin acts on together: a day, or every day of a run. */
function checkIds(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  if (unique.length === 0 || !unique.every(isUuid)) throw new DomainError("not_found");
  return unique;
}

/** Renames one holiday; refused (as an `err`) with `forbidden`, `not_found`, or `invalid_input`. */
export function renameHoliday(ctx: ServiceContext, actor: Actor, id: string, rawName: string): Promise<ServiceResult<HolidayDto>> {
  return attempt(async () => {
    const [row] = await renameHolidayRun(ctx, actor, [id], rawName);
    if (!row) throw new DomainError("not_found");
    return row;
  });
}

/**
 * Renames holidays together (every day of a run), each audited. Days already called
 * that are left alone.
 *
 * @returns The holidays as they are now, by date. Refused (as an `err`) with
 *   `forbidden`, `not_found` (any of them gone, or another company's), or `invalid_input`.
 */
export function renameHolidays(ctx: ServiceContext, actor: Actor, ids: readonly string[], rawName: string): Promise<ServiceResult<HolidayDto[]>> {
  return attempt(() => renameHolidayRun(ctx, actor, ids, rawName));
}

async function renameHolidayRun(ctx: ServiceContext, actor: Actor, ids: readonly string[], rawName: string): Promise<HolidayDto[]> {
  assertCanAdminister(actor);
  const wanted = checkIds(ids);
  const name = normalizeHolidayName(rawName);
  return inTransaction(ctx, actor.companyId, async (tx) => {
    await assertActiveAdmin(tx, actor);
    const before = await findHolidays(tx, actor.companyId, wanted);
    if (before.length !== wanted.length) throw new DomainError("not_found");
    const changing = before.filter((row) => row.name !== name);
    const after = await renameHolidayRows(
      tx,
      actor.companyId,
      changing.map((row) => row.id),
      name,
    );
    if (after.length !== changing.length) throw new DomainError("not_found");
    const renamed = new Map(after.map((row) => [row.id, row]));
    for (const row of changing) await record(tx, actor, ADMIN_EVENT_TYPES.holidayRenamed, { before: row, after: renamed.get(row.id)! });
    return before.map((row) => toHolidayDto(renamed.get(row.id) ?? row));
  });
}

/**
 * Deletes a holiday and recounts the requests on its date.
 *
 * @returns The recount. Refused (as an `err`) with `forbidden`, `not_found`, or as
 *   {@link recountLeave}.
 */
export function deleteHoliday(ctx: ServiceContext, actor: Actor, id: string): Promise<ServiceResult<RecountOutcome>> {
  return attempt(() => removeHolidays(ctx, actor, [id]));
}

/**
 * Deletes holidays together (every day of a run), each audited, and recounts the
 * requests on their dates once.
 *
 * @returns The recount. Refused (as an `err`) with `forbidden`, `not_found` (any of them
 *   gone, or another company's; nothing is deleted then), or as {@link recountLeave}.
 */
export function deleteHolidays(ctx: ServiceContext, actor: Actor, ids: readonly string[]): Promise<ServiceResult<RecountOutcome>> {
  return attempt(() => removeHolidays(ctx, actor, ids));
}

async function removeHolidays(ctx: ServiceContext, actor: Actor, ids: readonly string[]): Promise<RecountOutcome> {
  assertCanAdminister(actor);
  const wanted = checkIds(ids);
  return commitThenNotify(ctx, actor.companyId, async (tx) => {
    await beginCalendarChange(tx, actor);
    const deleted = await deleteHolidayRows(tx, actor.companyId, wanted);
    if (deleted.length !== wanted.length) throw new DomainError("not_found");
    for (const row of deleted) await record(tx, actor, ADMIN_EVENT_TYPES.holidayDeleted, { before: row, after: null });
    const { outcome, notify } = await recountLeave(tx, ctx, actor, { kind: "holidays", added: [], removed: deleted.map(fact) });
    return { result: outcome, notify };
  });
}
