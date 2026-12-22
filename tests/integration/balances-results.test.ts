import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { setAllowanceOverride } from "@/modules/balances";
import { addLeaveType, allowancesOf, companyAudit, companyEvents, seedCompany } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";

/**
 * ADR-0003 for the balances commands: an expected failure comes back as `err` (not a throw),
 * and only after the transaction has rolled back, even when it came after a write.
 */
describe("balances use cases return results", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  test("an override that writes, then fails, is an err value and leaves no row, audit or event", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" }, ana: { createdAt: "2024-06-01T00:00:00Z" } });
    const vac = await addLeaveType(t.db, co.companyId, { code: "VAC", defaultAllowanceDays: 10, carryoverEnabled: true });
    // An unknown policy is only read for the re-carry, which runs after last year's row and its audit are written.
    await t.db.update(schema.companies).set({ allowancePolicy: "accrual_monthly" }).where(eq(schema.companies.id, co.companyId));
    const ctx = createTestContext(t.db);

    const result = await setAllowanceOverride(ctx, co.people.boss, {
      userId: co.people.ana.id,
      leaveTypeId: vac,
      year: 2025,
      days: 4,
      adjustmentDays: 0,
      reason: "Was wrong",
    });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "policy_unavailable");
    assert.deepEqual(await allowancesOf(t.db, co.people.ana.id), []);
    assert.deepEqual(await companyAudit(t.db, co.companyId, "allowance."), []);
    assert.deepEqual(await companyEvents(t.db, co.companyId, "balance."), []);
  });

  test("an override that succeeds is an ok value carrying the row", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" }, ana: {} });
    const ctx = createTestContext(t.db);
    const result = await setAllowanceOverride(ctx, co.people.boss, {
      userId: co.people.ana.id,
      leaveTypeId: co.pto,
      year: 2026,
      days: 12,
      adjustmentDays: 0,
      reason: "Contract",
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.value.changed, true);
    assert.equal(result.value.row.days, 12);
  });
});
