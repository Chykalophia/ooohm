import { type CalendarDate } from "@/domain/calendar-date";
import { type ServiceResult, fromDomainError, ok } from "@/shared/lib/result";
import { type DayPortion, type LeaveRange, assertValidRange } from "./leave-request";

/**
 * The dates a request covers and the part of the day: a value, equal to another with the
 * same start, end and portion. Built only through {@link createDateRange}, which checks the
 * same rules as {@link assertValidRange}, so a `DateRange` in hand is always valid.
 */
export type DateRange = Readonly<LeaveRange>;

/**
 * Checks and builds a range. Errors (as `ServiceResult` errors, not throws): `invalid_input`
 * for dates that are not real, `invalid_date_range` when the end precedes the start,
 * `range_too_long` past a year, `half_day_multi_day` for a half day across several dates.
 */
export function createDateRange(startDate: string, endDate: string, dayPortion: DayPortion = "full"): ServiceResult<DateRange> {
  const range: LeaveRange = { startDate: startDate as CalendarDate, endDate: endDate as CalendarDate, dayPortion };
  try {
    assertValidRange(range);
  } catch (error) {
    return fromDomainError(error);
  }
  return ok(Object.freeze(range));
}

/** Value equality of two ranges. */
export function sameDateRange(a: DateRange, b: DateRange): boolean {
  return a.startDate === b.startDate && a.endDate === b.endDate && a.dayPortion === b.dayPortion;
}
