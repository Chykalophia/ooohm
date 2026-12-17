import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor } from "@/domain/actor";
import { type CalendarChange, NOTHING_RECOUNTED, type RecountLeaveType, recountCore } from "@/modules/leave/application/recount-leave-core";
import type { YearDays } from "@/modules/leave/domain";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { attempt } from "@/shared/lib/result";
import { createRecountWorld, type Person } from "../../../../support/recount-world";

const admin = { id: "admin", companyId: "c1", role: "admin", source: { kind: "user", userId: "admin" } } as unknown as Actor;
const ana: Person = { id: "ana", name: "Ana", email: "ana@example.com" };
const bo: Person = { id: "bo", name: "Bo", email: "bo@example.com" };
const pto: RecountLeaveType = { id: "pto", name: "PTO", countsAgainstAllowance: true, defaultAllowanceDays: 25, carryoverEnabled: false, carryoverMaxDays: null };
const NOW = new Date("2026-11-10T12:00:00Z");
const env = (now = NOW) => ({ actor: admin, now, appUrl: "https://x" });

type Seed = Partial<Omit<StoredLeaveRequest, "days">> & { split: YearDays[] };
const request = ({ split, ...over }: Seed) =>
  [
    {
      id: "r1",
      userId: "ana",
      leaveTypeId: "pto",
      startDate: "2026-11-02",
      endDate: "2026-11-06",
      dayPortion: "full" as const,
      note: null,
      status: "approved" as const,
      approverId: "manager",
      ...over,
    },
    split,
  ] as const;

function world(seeds: Seed[], over: Partial<Parameters<typeof createRecountWorld>[0]> = {}) {
  const w = createRecountWorld({ people: [ana, bo], leaveTypes: [pto], ...over });
  for (const seed of seeds) w.add(...request(seed));
  return w;
}
const recount = (w: ReturnType<typeof createRecountWorld>, change: CalendarChange, now?: Date) =>
  attempt(() => recountCore(w.ports(admin), env(now), change));
const holiday = (date: string, name = "Holiday") => ({ date, name });
const added = (...dates: string[]): CalendarChange => ({ kind: "holidays", added: dates.map((d) => holiday(d)), removed: [] });
const removed = (...dates: string[]): CalendarChange => ({ kind: "holidays", added: [], removed: dates.map((d) => holiday(d)) });
type Mail = { previousDays: number; cause: unknown; overdrawn: string | null; link: string; recipientName: string };

describe("recounting leave after the company calendar changed, on fakes", () => {
  test("a new holiday on approved leave takes a day off it: split, total and record in that order, and the person is told", async () => {
    const w = world([{ split: [{ year: 2026, days: 5 }] }], { holidays: ["2026-11-04", "2026-12-24"] });
    const result = await recount(w, added("2026-11-04", "2026-12-24"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome, { recounted: 1, nowFree: 0, overdrawn: [] });
    assert.deepEqual(w.asked.locked, [["2026-11-04", "2026-12-24"]]);
    assert.deepEqual(w.asked.holidayWindow, [["2026-11-02", "2026-11-06"]]);
    assert.deepEqual(w.splits.get("r1"), [{ year: 2026, days: 4 }]);
    assert.deepEqual(w.writes, ["split r1", "days r1", "record r1"]);
    assert.deepEqual(w.recorded.map((r) => [r.before.days, r.after.days, r.source]), [[5, 4, { kind: "user", userId: "admin", via: "holiday_change" }]]);
    assert.deepEqual(result.value.notify.map((n) => [n.type, n.to]), [["leave.recounted", "ana@example.com"]]);
    const data = result.value.notify[0]?.data as Mail;
    assert.deepEqual([data.previousDays, data.overdrawn, data.link, data.recipientName], [5, null, "https://x/", "Ana"]);
    assert.deepEqual(data.cause, { kind: "holidays", added: [holiday("2026-11-04")], removed: [] }, "only the holiday on the request's dates");
  });

  test("holidays only in closed years recount nothing and lock nothing", async () => {
    const w = world([{ startDate: "2025-12-29", endDate: "2025-12-31", split: [{ year: 2025, days: 3 }] }], { holidays: ["2025-12-30"] });
    const result = await recount(w, added("2025-12-30"));
    assert.ok(result.ok);
    assert.deepEqual(result.value, { outcome: NOTHING_RECOUNTED, notify: [] });
    assert.deepEqual(w.asked.locked, []);
  });

  test("the open year is the company's: just past New Year in Auckland, a December holiday is in a closed year", async () => {
    const w = world([{ startDate: "2026-12-28", endDate: "2026-12-31", split: [{ year: 2026, days: 4 }] }], {
      settings: { timezone: "Pacific/Auckland", workingDays: [1, 2, 3, 4, 5], allowancePolicy: "annual_calendar_year" },
      holidays: ["2026-12-29"],
    });
    const result = await recount(w, added("2026-12-29"), new Date("2026-12-31T12:00:00Z"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome, NOTHING_RECOUNTED);
    assert.deepEqual(w.asked.locked, []);
  });

  test("no active request on the dates: one lock, no writes", async () => {
    const w = world([{ status: "cancelled", split: [{ year: 2026, days: 5 }] }, { id: "other", companyId: "c2", split: [{ year: 2026, days: 5 }] }], { holidays: ["2026-11-04"] });
    const result = await recount(w, added("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value, { outcome: NOTHING_RECOUNTED, notify: [] });
    assert.equal(w.asked.locked.length, 1);
    assert.deepEqual(w.writes, []);
  });

  test("a request the change does not move (a holiday on its weekend) is left alone", async () => {
    const w = world([{ endDate: "2026-11-09", split: [{ year: 2026, days: 6 }] }], { holidays: ["2026-11-07"] });
    const result = await recount(w, added("2026-11-07"));
    assert.ok(result.ok);
    assert.deepEqual(result.value, { outcome: NOTHING_RECOUNTED, notify: [] });
    assert.deepEqual(w.writes, []);
  });

  test("leave that now falls wholly on a holiday is kept at 0 days, still approved", async () => {
    const w = world([{ startDate: "2026-11-04", endDate: "2026-11-04", split: [{ year: 2026, days: 1 }] }], { holidays: ["2026-11-04"] });
    const result = await recount(w, added("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome, { recounted: 1, nowFree: 1, overdrawn: [] });
    assert.deepEqual([w.requests[0]?.status, w.requests[0]?.days], ["approved", 0]);
    assert.deepEqual(w.splits.get("r1"), []);
    assert.equal(result.value.notify.length, 1);
  });

  test("a deleted holiday that overdraws the balance: the admin and the person both hear how far over", async () => {
    const w = world([{ split: [{ year: 2026, days: 4 }] }], { allowances: [{ userId: "ana", leaveTypeId: "pto", year: 2026, days: 4 }] });
    const result = await recount(w, removed("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn, [{ userId: "ana", leaveTypeId: "pto", personName: "Ana", leaveTypeName: "PTO", year: 2026, over: 1 }]);
    const data = result.value.notify[0]?.data as Mail;
    assert.equal(data.overdrawn, "1 day over your PTO balance for 2026");
    assert.deepEqual(data.cause, { kind: "holidays", added: [], removed: [holiday("2026-11-04")] });
  });

  test("a deleted holiday within the balance: emailed, nobody over", async () => {
    const w = world([{ split: [{ year: 2026, days: 4 }] }]);
    const result = await recount(w, removed("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome, { recounted: 1, nowFree: 0, overdrawn: [] });
    assert.equal((result.value.notify[0]?.data as Mail).overdrawn, null);
  });

  test("a type without a default and no row is untracked, so growing it overdraws nothing", async () => {
    const w = world([{ split: [{ year: 2026, days: 4 }] }], { leaveTypes: [{ ...pto, defaultAllowanceDays: null }] });
    const result = await recount(w, removed("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn, []);
  });

  test("a deactivated person is recounted and named to the admin, but not emailed", async () => {
    const w = world([{ split: [{ year: 2026, days: 4 }] }], {
      people: [{ ...ana, isActive: false }],
      allowances: [{ userId: "ana", leaveTypeId: "pto", year: 2026, days: 4 }],
    });
    const result = await recount(w, removed("2026-11-04"));
    assert.ok(result.ok);
    assert.equal(result.value.outcome.recounted, 1);
    assert.deepEqual(result.value.outcome.overdrawn.map((o) => o.personName), ["Ana"]);
    assert.deepEqual(result.value.notify, []);
  });

  test("someone no longer found is 'Someone' to the admin and gets no email", async () => {
    const w = world([{ split: [{ year: 2026, days: 4 }] }], { people: [], allowances: [{ userId: "ana", leaveTypeId: "pto", year: 2026, days: 4 }] });
    const result = await recount(w, removed("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn.map((o) => o.personName), ["Someone"]);
    assert.deepEqual(result.value.notify, []);
  });

  test("a leave type no longer found: no balance to check, and the email calls it Leave", async () => {
    const w = world([{ split: [{ year: 2026, days: 4 }] }], { leaveTypes: [] });
    const result = await recount(w, removed("2026-11-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn, []);
    assert.equal((result.value.notify[0]?.data as { leave: { leaveTypeName: string } }).leave.leaveTypeName, "Leave");
  });
});

describe("recounting after the working days changed, on fakes", () => {
  const change: CalendarChange = { kind: "working_days", previous: [1, 2, 3, 4, 5] };
  const settings = { timezone: "UTC", workingDays: [1, 2, 4, 5], allowancePolicy: "annual_calendar_year" };

  test("every open request is recounted in lock order; a closed year's part keeps its days; the source is the working-days change", async () => {
    const w = world(
      [
        { id: "late", startDate: "2026-11-02", endDate: "2026-11-06", split: [{ year: 2026, days: 5 }] },
        { id: "early", userId: "bo", startDate: "2026-10-05", endDate: "2026-10-07", split: [{ year: 2026, days: 3 }] },
        { id: "span", startDate: "2025-12-29", endDate: "2026-01-02", split: [{ year: 2025, days: 3 }, { year: 2026, days: 2 }] },
        { id: "past", startDate: "2025-11-03", endDate: "2025-11-07", split: [{ year: 2025, days: 5 }] },
      ],
      { settings },
    );
    const result = await recount(w, change);
    assert.ok(result.ok);
    assert.deepEqual(w.asked.locked, [{ from: "2026-01-01" }]);
    assert.deepEqual(w.writes, ["split early", "days early", "record early", "split late", "days late", "record late"]);
    assert.deepEqual(w.splits.get("span"), [{ year: 2025, days: 3 }, { year: 2026, days: 2 }], "Wed Dec 31 2025 stays counted");
    assert.deepEqual(w.recorded.map((r) => r.source), [
      { kind: "user", userId: "admin", via: "working_days_change" },
      { kind: "user", userId: "admin", via: "working_days_change" },
    ]);
    assert.deepEqual(result.value.notify.map((n) => [n.to, (n.data as Mail).cause]), [
      ["bo@example.com", { kind: "working_days" }],
      ["ana@example.com", { kind: "working_days" }],
    ]);
  });
});

describe("a recount that moves days between years, on fakes", () => {
  // Mon Dec 28 2026 to Tue Jan 5 2027. Before: Jan 4 was a holiday (4 + 2 days); after: Dec 29 is one (3 + 3).
  const span = { startDate: "2026-12-28", endDate: "2027-01-05", split: [{ year: 2026, days: 4 }, { year: 2027, days: 2 }] };
  const change: CalendarChange = { kind: "holidays", added: [holiday("2026-12-29")], removed: [holiday("2027-01-04")] };

  test("the same total, within the balance: recounted, but no one's plans change, so no email", async () => {
    const w = world([span], { holidays: ["2026-12-29"] });
    const result = await recount(w, change);
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome, { recounted: 1, nowFree: 0, overdrawn: [] });
    assert.deepEqual(w.splits.get("r1"), [{ year: 2026, days: 3 }, { year: 2027, days: 3 }]);
    assert.deepEqual(result.value.notify, []);
  });

  test("the same total, but next year is now over: the person is told", async () => {
    const w = world([span], { holidays: ["2026-12-29"], allowances: [{ userId: "ana", leaveTypeId: "pto", year: 2027, days: 2 }] });
    const result = await recount(w, change);
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn.map((o) => [o.year, o.over]), [[2027, 1]]);
    assert.equal((result.value.notify[0]?.data as Mail).overdrawn, "1 day over your PTO balance for 2027");
  });

  test("a year the recount charged less is not reported, even when it was already over", async () => {
    const w = world([span], { holidays: ["2026-12-29"], allowances: [{ userId: "ana", leaveTypeId: "pto", year: 2026, days: 2 }] });
    const result = await recount(w, change);
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn, []);
    assert.deepEqual(result.value.notify, []);
  });

  test("leave across New Year can overdraw both years, and the email names both", async () => {
    const w = world([{ ...span, split: [{ year: 2026, days: 3 }, { year: 2027, days: 2 }] }], {
      allowances: [
        { userId: "ana", leaveTypeId: "pto", year: 2026, days: 3 },
        { userId: "ana", leaveTypeId: "pto", year: 2027, days: 2 },
      ],
    });
    const result = await recount(w, removed("2026-12-29", "2027-01-04"));
    assert.ok(result.ok);
    assert.deepEqual(result.value.outcome.overdrawn.map((o) => [o.year, o.over]), [[2026, 1], [2027, 1]]);
    assert.equal((result.value.notify[0]?.data as Mail).overdrawn, "1 day over your PTO balance for 2026 and 1 day over your PTO balance for 2027");
  });
});

describe("recount refusals, on fakes", () => {
  test("no company: no_company, before anything is locked", async () => {
    const w = world([{ split: [{ year: 2026, days: 5 }] }], { settings: null });
    const result = await recount(w, added("2026-11-04"));
    assert.deepEqual(result.ok ? null : result.error.code, "no_company");
    assert.deepEqual(w.asked.locked, []);
  });

  test("an unknown allowance policy: policy_unavailable, before anything is locked", async () => {
    const w = world([{ split: [{ year: 2026, days: 5 }] }], { settings: { timezone: "UTC", workingDays: [1, 2, 3, 4, 5], allowancePolicy: "nope" } });
    const result = await recount(w, added("2026-11-04"));
    assert.deepEqual(result.ok ? null : result.error.code, "policy_unavailable");
    assert.deepEqual(w.asked.locked, []);
  });
});
