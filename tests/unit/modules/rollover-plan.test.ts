import assert from "node:assert/strict";
import { test } from "node:test";
import { type TypeRolloverAction, type TypeRolloverFacts, AnnualCalendarYearPolicy, planTypeRollover } from "@/modules/balances/domain";
import { createInMemoryAllowanceStore } from "../../support/in-memory-allowance-store";

const facts = (over: Partial<TypeRolloverFacts> = {}): TypeRolloverFacts => ({ carry: null, existing: null, defaultAllowanceDays: 25, latestDays: null, ...over });

test("nothing carries and the type has a default: nothing is written, the default covers next year", () => {
  assert.deepEqual(planTypeRollover(facts()), { kind: "none" });
  assert.deepEqual(planTypeRollover(facts({ carry: 0 })), { kind: "none" });
});

test("something carries and next year has no row: the row is created from the default with the carry", () => {
  assert.deepEqual(planTypeRollover(facts({ carry: 5 })), { kind: "create", days: 25, carry: 5, reason: "carryover" });
});

test("a type without a default copies the person's latest allowance forward, with or without a carry; nobody with no row gets one", () => {
  assert.deepEqual(planTypeRollover(facts({ defaultAllowanceDays: null, latestDays: 18 })), { kind: "create", days: 18, carry: 0, reason: "allowance_created" });
  assert.deepEqual(planTypeRollover(facts({ defaultAllowanceDays: null, latestDays: 18, carry: 3 })), { kind: "create", days: 18, carry: 3, reason: "carryover" });
  assert.deepEqual(planTypeRollover(facts({ defaultAllowanceDays: null, latestDays: null, carry: 3 })), { kind: "none" });
});

test("an existing row changes only its carried-over days, and only when they differ", () => {
  const existing = { id: "row-1", carriedOverDays: 2 };
  assert.deepEqual(planTypeRollover(facts({ existing, carry: 5 })), { kind: "set_carry", rowId: "row-1", carry: 5 });
  assert.deepEqual(planTypeRollover(facts({ existing, carry: 2 })), { kind: "none" });
  assert.deepEqual(planTypeRollover(facts({ existing, carry: null })), { kind: "none" }, "carryover off leaves the row alone");
});

// Rolling a person over twice, on the in-memory store: the second run writes nothing.
const policy = new AnnualCalendarYearPolicy();
const casual = { countsAgainstAllowance: true, defaultAllowanceDays: 25 as number | null, carryoverEnabled: false, carryoverMaxDays: null as number | null };

async function rollOver(store: ReturnType<typeof createInMemoryAllowanceStore>, type: typeof casual & { id: string }, closingYear: number, booked: number) {
  const nextYear = closingYear + 1;
  const rows = await store.list({ userIds: ["u1"], years: [closingYear, nextYear], leaveTypeIds: [type.id] });
  const closing = rows.find((r) => r.year === closingYear) ?? null;
  const balance = policy.balance({
    leaveType: type,
    allowance: closing ? { days: closing.days, carriedOverDays: closing.carriedOverDays, adjustmentDays: closing.adjustmentDays } : null,
    booked: { approved: booked, pending: 0 },
  });
  const existing = rows.find((r) => r.year === nextYear);
  const action: TypeRolloverAction = planTypeRollover({
    carry: policy.carryover(type, balance),
    existing: existing ? { id: existing.id, carriedOverDays: existing.carriedOverDays } : null,
    defaultAllowanceDays: type.defaultAllowanceDays,
    latestDays: type.defaultAllowanceDays === null ? (closing?.days ?? null) : null,
  });
  if (action.kind === "set_carry") await store.setCarriedOverDays(action.rowId, action.carry);
  if (action.kind === "create") await store.insertMissing([{ userId: "u1", leaveTypeId: type.id, year: nextYear, days: action.days, carriedOverDays: action.carry }]);
  return action.kind;
}

test("carryover is off by default: a year with days left creates nothing for a type with a default", async () => {
  const store = createInMemoryAllowanceStore();
  await store.insertMissing([{ userId: "u1", leaveTypeId: "pto", year: 2026, days: 25 }]);
  assert.equal(await rollOver(store, { ...casual, id: "pto" }, 2026, 10), "none");
  assert.equal(store.all().length, 1);
});

test("with carryover on, the unused days are carried up to the cap, and a second run changes nothing", async () => {
  const store = createInMemoryAllowanceStore();
  const pto = { ...casual, id: "pto", carryoverEnabled: true, carryoverMaxDays: 5 };
  await store.insertMissing([{ userId: "u1", leaveTypeId: "pto", year: 2026, days: 25 }]);
  assert.equal(await rollOver(store, pto, 2026, 10), "create");
  assert.equal(store.all().find((r) => r.year === 2027)?.carriedOverDays, 5, "15 left, capped at 5");
  const snapshot = JSON.stringify(store.all());
  assert.equal(await rollOver(store, pto, 2026, 10), "none");
  assert.equal(JSON.stringify(store.all()), snapshot, "the second run wrote nothing");
});

test("fewer days left than the cap carry in full; none left carries nothing", async () => {
  const store = createInMemoryAllowanceStore();
  const pto = { ...casual, id: "pto", carryoverEnabled: true, carryoverMaxDays: 5 };
  await store.insertMissing([{ userId: "u1", leaveTypeId: "pto", year: 2026, days: 25 }]);
  await rollOver(store, pto, 2026, 22);
  assert.equal(store.all().find((r) => r.year === 2027)?.carriedOverDays, 3);
  const none = createInMemoryAllowanceStore();
  await none.insertMissing([{ userId: "u1", leaveTypeId: "pto", year: 2026, days: 25 }]);
  assert.equal(await rollOver(none, pto, 2026, 25), "none");
});
