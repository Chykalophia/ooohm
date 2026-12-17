import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveAllowancePolicy } from "@/modules/balances/domain/allowance-policy";
import { type LeaveTypeForRollover, type RollMemberJob, rollMember } from "@/modules/balances/application/roll-over-year";
import type { StoredAllowance } from "@/modules/balances/ports";
import { createInMemoryAllowanceStore } from "../../support/in-memory-allowance-store";

const policy = resolveAllowancePolicy("annual_calendar_year");
const base = { countsAgainstAllowance: true, carryoverMaxDays: null };
/** Carries, with a default. */
const pto: LeaveTypeForRollover = { ...base, id: "pto", defaultAllowanceDays: 25, carryoverEnabled: true };
/** A default, no carry. */
const sick: LeaveTypeForRollover = { ...base, id: "sick", defaultAllowanceDays: 10, carryoverEnabled: false };
/** No default, no carry: each year copies the latest row. */
const study: LeaveTypeForRollover = { ...base, id: "study", defaultAllowanceDays: null, carryoverEnabled: false };

/** Mia's company in memory, closing 2026: 25 days of PTO with 20 taken, and 12 study days from 2025. */
function setup(member: { isActive?: boolean; departmentId?: string } = {}) {
  const store = createInMemoryAllowanceStore();
  store.addMember({ id: "mia", companyId: "c1", ...member });
  void store.insertMissing([
    { userId: "mia", leaveTypeId: "pto", year: 2026, days: 25 },
    { userId: "mia", leaveTypeId: "study", year: 2025, days: 12 },
  ]);
  store.book({ userId: "mia", leaveTypeId: "pto", status: "approved", split: [{ year: 2026, days: 20 }] });
  store.calls.length = 0;
  const recorded: { reason: string; before: StoredAllowance | null; after: StoredAllowance }[] = [];
  const world = { store, record: async (c: (typeof recorded)[number]) => void recorded.push(c) };
  const row = (leaveTypeId: string, year: number) => store.all().find((r) => r.userId === "mia" && r.leaveTypeId === leaveTypeId && r.year === year);
  return { store, recorded, world, row };
}

const job = (over: Partial<RollMemberJob> = {}): RollMemberJob => ({
  companyId: "c1",
  timezone: "UTC",
  policy,
  memberId: "mia",
  memberCreatedAt: new Date("2025-03-01T00:00:00Z"),
  types: [pto, sick, study],
  createDefaults: true,
  closingYear: 2026,
  currentYear: 2027,
  ...over,
});

describe("rolling one person into the next year, on fakes", () => {
  test("the nightly run: unused PTO carries, the study row is copied forward, and sick gets this year's default row", async () => {
    const { world, recorded, row } = setup();
    const result = await rollMember(world, job());
    assert.deepEqual(result, { carried: 1, created: 2 });
    assert.deepEqual([row("pto", 2027)?.days, row("pto", 2027)?.carriedOverDays], [25, 5]);
    assert.equal(row("study", 2027)?.days, 12);
    assert.equal(row("sick", 2027)?.days, 10);
    assert.deepEqual(
      recorded.map((r) => [r.reason, r.after.leaveTypeId, r.before]),
      [
        ["carryover", "pto", null],
        ["allowance_created", "study", null],
        ["allowance_created", "sick", null],
      ],
    );
  });

  test("the member is locked first, then their defaults, rows and booked days are read, booked days only for the carrying types", async () => {
    const { world, store } = setup();
    const asked: unknown[] = [];
    const bookedDays = store.bookedDays.bind(store);
    store.bookedDays = (scope) => (asked.push(scope), bookedDays(scope));
    await rollMember(world, job());
    assert.deepEqual(store.calls.slice(0, 4), ["lockMember", "allowanceDefaults", "list", "bookedDays"]);
    assert.deepEqual(asked, [{ userIds: ["mia"], years: [2026], leaveTypeIds: ["pto"] }]);
  });

  test("a second run writes nothing", async () => {
    const { world, recorded } = setup();
    await rollMember(world, job());
    const again = await rollMember(world, job());
    assert.deepEqual(again, { carried: 0, created: 0 });
    assert.equal(recorded.length, 3);
  });

  test("a deactivated member, or someone not of the company, is skipped without reading or writing anything else", async () => {
    for (const [name, s, j] of [
      ["deactivated", setup({ isActive: false }), job()],
      ["other company", setup(), job({ companyId: "c2" })],
    ] as const) {
      const result = await rollMember(s.world, j);
      assert.deepEqual(result, { carried: 0, created: 0 }, name);
      assert.deepEqual(s.store.calls, ["lockMember"], name);
      assert.deepEqual(s.recorded, [], name);
    }
  });

  test("someone who joined after the closing year (in the company's time zone) carries nothing, but still gets this year's rows", async () => {
    const { world, row } = setup();
    // Dec 31 2026, 20:00 UTC is already 2027 in Auckland.
    const result = await rollMember(world, job({ timezone: "Pacific/Auckland", memberCreatedAt: new Date("2026-12-31T20:00:00Z") }));
    assert.deepEqual(result, { carried: 0, created: 3 });
    assert.deepEqual([row("pto", 2027)?.days, row("pto", 2027)?.carriedOverDays], [25, 0], "PTO's row is the default, nothing carried");
  });

  test("a re-carry (no defaults) carries and copies forward, but creates no default rows", async () => {
    const { world, row } = setup();
    const result = await rollMember(world, job({ createDefaults: false }));
    assert.deepEqual(result, { carried: 1, created: 1 });
    assert.equal(row("sick", 2027), undefined);
  });

  test("an existing current-year row is never overwritten by the default", async () => {
    const { world, store, row } = setup();
    await store.insertMissing([{ userId: "mia", leaveTypeId: "sick", year: 2027, days: 3 }]);
    const result = await rollMember(world, job({ types: [sick] }));
    assert.deepEqual(result, { carried: 0, created: 0 });
    assert.equal(row("sick", 2027)?.days, 3);
  });

  test("the member's allowance rule replaces the type's default, for this year's row and the carry", async () => {
    const { world, store, row } = setup({ departmentId: "eng" });
    store.addRule({ companyId: "c1", leaveTypeId: "sick", departmentId: "eng", levelId: null, days: 15 });
    store.addRule({ companyId: "c1", leaveTypeId: "pto", departmentId: "eng", levelId: null, days: 30 });
    await rollMember(world, job());
    assert.equal(row("sick", 2027)?.days, 15);
    assert.deepEqual([row("pto", 2027)?.days, row("pto", 2027)?.carriedOverDays], [30, 5], "2026's own row (25) still sets the carry");
  });

  test("a rule that gives a type without a default one: no copy forward, a default row instead", async () => {
    const { world, store, row } = setup({ departmentId: "eng" });
    store.addRule({ companyId: "c1", leaveTypeId: "study", departmentId: "eng", levelId: null, days: 4 });
    await rollMember(world, job({ types: [study] }));
    assert.equal(row("study", 2027)?.days, 4);
  });
});
