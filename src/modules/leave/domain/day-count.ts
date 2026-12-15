import { DomainError } from "@/domain/errors";
import { type ServiceResult, err, fromDomainError, ok } from "@/shared/lib/result";
import { type DateRange } from "./date-range";
import { type WorkCalendar, countLeaveDays } from "./leave-days";

declare const dayCount: unique symbol;

/**
 * Working days a request costs: never negative, with one decimal place (a half day is 0.5).
 * Built through {@link createDayCount} or {@link countDays}.
 */
export type DayCount = number & { readonly [dayCount]: true };

/** Checks `value` is a whole or half day count of at most one decimal place and not negative. */
export function createDayCount(value: number): ServiceResult<DayCount> {
  if (!Number.isFinite(value) || value < 0 || Math.round(value * 10) / 10 !== value) {
    return err({ code: "invalid_input", message: "A day count is not negative and has at most one decimal place." });
  }
  return ok(value as DayCount);
}

/**
 * What `range` costs on `calendar`: weekends and company holidays never count. A half day
 * costs 0.5 and only on a single date (`half_day_multi_day` is a range error, so a
 * {@link DateRange} never carries it).
 */
export function countDays(range: DateRange, calendar: WorkCalendar): ServiceResult<DayCount> {
  try {
    return createDayCount(countLeaveDays(range, calendar));
  } catch (error) {
    return error instanceof DomainError ? fromDomainError(error) : fromDomainError(new DomainError("invalid_input"));
  }
}
