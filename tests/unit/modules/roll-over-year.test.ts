import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveAllowancePolicy } from "@/modules/balances/domain/allowance-policy";
import { balanceInputs, typeDefaults } from "@/modules/balances/application/balances";
import { rollType, type LeaveTypeForRollover } from "@/modules/balances/application/roll-over-year";
import type { StoredAllowance } from "@/modules/balances/ports";
import { createInMemoryAllowanceStore } from "../../support/in-memory-allowance-store";

const policy = resolveAllowancePolicy("annual_calendar_year");
const MIA = "mia";
const PTO = "pto";

/** One person's rollover of one type out of 2026, on an in-memory store; run it as many times as asked. */
async function roll(opts: {
  type: Partial<LeaveTypeForRollover> & { defaultAllowanceDays: number | null };
  rows: { year: number; days: number; carriedOverDays?: number }[];
  booked?: number;
  runs?: number;
}) {
  const store = createInMemoryAllowanceStore();
  await store.insertMissing(opts.rows.map((r) => ({ userId: MIA, leaveTypeId: PTO, ...r })));
  const recorded: { reason: string; before: StoredAllowance | null; after: StoredAllowance }[] = [];
  const leaveType = { id: PTO, countsAgainstAllowance: true, carryoverEnabled: true, carryoverMaxDays: null, ...opts.type };
  const outcomes: (string | null)[] = [];
  for (let run = 0; run < (opts.runs ?? 1); run++) {
    const rows = await store.list({ userIds: [MIA], years: [2026, 2027], leaveTypeIds: [PTO] });
    const booked = opts.booked ? [{ userId: MIA, leaveTypeId: PTO, year: 2026, approved: opts.booked, pending: 0 }] : [];
    const inputs = balanceInputs(rows, booked, typeDefaults);
    outcomes.push(
      await rollType(
        { store, record: async (c) => void recorded.push(c) },
        { policy, closingYear: 2026 },
        { memberId: MIA, leaveType, carryIds: new Set(leaveType.carryoverEnabled ? [PTO] : []), inputs, nextYear: 2027 },
      ),
    );
  }
  return { store, recorded, outcomes, next: (await store.find({ userId: MIA, leaveTypeId: PTO, year: 2027 })) ?? null };
}

describe("rolling one leave type into next year, on fakes", () => {
  test("unused days carry into a new row from the type's default, and it is recorded once", async () => {
    const { next, recorded, outcomes } = await roll({ type: { defaultAllowanceDays: 25 }, rows: [{ year: 2026, days: 25 }], booked: 20 });
    assert.deepEqual([next?.days, next?.carriedOverDays], [25, 5]);
    assert.deepEqual(outcomes, ["carried"]);
    assert.deepEqual(recorded.map((r) => [r.reason, r.before, r.after.carriedOverDays]), [["carryover", null, 5]]);
  });

  test("running it twice changes nothing the second time", async () => {
    const { outcomes, recorded } = await roll({ type: { defaultAllowanceDays: 25 }, rows: [{ year: 2026, days: 25 }], booked: 20, runs: 2 });
    assert.deepEqual(outcomes, ["carried", null]);
    assert.equal(recorded.length, 1);
  });

  test("the carry is capped by carryoverMaxDays", async () => {
    const { next } = await roll({ type: { defaultAllowanceDays: 25, carryoverMaxDays: 2 }, rows: [{ year: 2026, days: 25 }], booked: 20 });
    assert.equal(next?.carriedOverDays, 2);
  });

  test("with carryover off nothing is carried, and with a default no row is made (the nightly run creates it)", async () => {
    const { next, outcomes } = await roll({ type: { defaultAllowanceDays: 25, carryoverEnabled: false }, rows: [{ year: 2026, days: 25 }], booked: 20 });
    assert.equal(next, null);
    assert.deepEqual(outcomes, [null]);
  });

  test("a type without a default copies the person's latest row forward, so next year has one", async () => {
    const { next, recorded } = await roll({ type: { defaultAllowanceDays: null, carryoverEnabled: false }, rows: [{ year: 2026, days: 12 }] });
    assert.deepEqual([next?.days, next?.carriedOverDays], [12, 0]);
    assert.equal(recorded.length, 1);
  });

  test("an existing next-year row only has its carried-over days updated, keeping its allowance", async () => {
    const { next, recorded } = await roll({
      type: { defaultAllowanceDays: 25 },
      rows: [{ year: 2026, days: 25 }, { year: 2027, days: 30, carriedOverDays: 0 }],
      booked: 20,
    });
    assert.deepEqual([next?.days, next?.carriedOverDays], [30, 5]);
    assert.deepEqual(recorded.map((r) => [r.reason, r.before?.carriedOverDays, r.after.carriedOverDays]), [["carryover", 0, 5]]);
  });
});
