import assert from "node:assert/strict";
import { test } from "node:test";
import { createDateRange, sameDateRange } from "@/modules/leave/domain";

const code = (r: ReturnType<typeof createDateRange>) => (r.ok ? "ok" : r.error.code);

test("a range ending before it starts is refused", () => {
  assert.equal(code(createDateRange("2026-03-10", "2026-03-09")), "invalid_date_range");
});

test("a range over a year is refused, and 366 days is the longest", () => {
  assert.equal(code(createDateRange("2026-01-01", "2027-01-02")), "range_too_long");
  assert.equal(code(createDateRange("2028-01-01", "2028-12-31")), "ok", "366 days in a leap year");
});

test("dates that are not real are refused", () => {
  assert.equal(code(createDateRange("2026-02-30", "2026-03-01")), "invalid_input");
  assert.equal(code(createDateRange("tomorrow", "2026-03-01")), "invalid_input");
});

test("a half day is one date only", () => {
  assert.equal(code(createDateRange("2026-03-09", "2026-03-09", "am")), "ok");
  assert.equal(code(createDateRange("2026-03-09", "2026-03-10", "pm")), "half_day_multi_day");
});

test("ranges are values: equal when start, end and portion match", () => {
  const a = createDateRange("2026-03-09", "2026-03-10");
  const b = createDateRange("2026-03-09", "2026-03-10");
  const c = createDateRange("2026-03-09", "2026-03-10", "am");
  assert.ok(a.ok && b.ok && c.ok === false);
  assert.ok(sameDateRange(a.value, b.value));
  assert.throws(() => {
    (a.value as { startDate: string }).startDate = "2026-01-01";
  }, TypeError, "a range cannot be changed once built");
});
