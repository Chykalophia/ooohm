import assert from "node:assert/strict";
import { test } from "node:test";
import type { CalendarDate } from "@/domain/calendar-date";
import { countDays, createDateRange, createDayCount, type WorkCalendar } from "@/modules/leave/domain";

// Mon-Fri, with Thursday 2026-11-26 a company holiday.
const calendar: WorkCalendar = { workingDays: [1, 2, 3, 4, 5], holidays: ["2026-11-26" as CalendarDate] };

function range(start: string, end: string, portion: "full" | "am" | "pm" = "full") {
  const r = createDateRange(start, end, portion);
  assert.ok(r.ok);
  return r.value;
}

test("a day count is not negative and has at most one decimal place", () => {
  assert.ok(createDayCount(0).ok);
  assert.ok(createDayCount(0.5).ok);
  assert.ok(createDayCount(12.5).ok);
  assert.equal(createDayCount(-1).ok, false);
  assert.equal(createDayCount(0.25).ok, false);
  assert.equal(createDayCount(Number.NaN).ok, false);
});

test("weekends and company holidays never count", () => {
  const week = countDays(range("2026-11-23", "2026-11-29"), calendar);
  assert.ok(week.ok);
  assert.equal(week.value, 4, "Mon-Fri less the Thursday holiday");
});

test("a half day costs 0.5", () => {
  const half = countDays(range("2026-11-23", "2026-11-23", "am"), calendar);
  assert.ok(half.ok);
  assert.equal(half.value, 0.5);
});
