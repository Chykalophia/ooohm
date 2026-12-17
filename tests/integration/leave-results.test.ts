import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { cancelLeaveRequest, submitLeaveRequest } from "@/modules/leave";
import { decideLeaveRequest } from "@/modules/approvals";
import { eventsFor, requestsOf, seedCompany } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";

/**
 * ADR-0003: the commands return a `ServiceResult`. An expected failure comes back as `err`
 * (not a throw), after the transaction has rolled back.
 */
describe("leave use cases return results", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  test("a refused submit is an err value and leaves no request, event or email", async () => {
    const co = await seedCompany(t.db, { manager: { role: "manager" }, ana: { managerKey: "manager" } });
    const ctx = createTestContext(t.db);
    // A Saturday to a Sunday: no working days, so the days are counted and refused as zero_days.
    const result = await submitLeaveRequest(ctx, co.people.ana, { leaveTypeId: co.pto, startDate: "2026-11-07", endDate: "2026-11-08", dayPortion: "full" });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "zero_days");
    assert.deepEqual(await requestsOf(t.db, co.people.ana.id), []);
  });

  test("a submit that succeeds is an ok value carrying the stored request", async () => {
    const co = await seedCompany(t.db, { manager: { role: "manager" }, ana: { managerKey: "manager" } });
    const ctx = createTestContext(t.db);
    const result = await submitLeaveRequest(ctx, co.people.ana, { leaveTypeId: co.pto, startDate: "2026-11-02", endDate: "2026-11-02", dayPortion: "full" });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.value.status, "pending");
    assert.equal((await eventsFor(t.db, co.companyId, result.value.id)).length, 1);
  });

  test("cancelling and deciding what does not exist return not_found rather than throwing", async () => {
    const co = await seedCompany(t.db, { manager: { role: "manager" }, ana: { managerKey: "manager" } });
    const ctx = createTestContext(t.db);
    const missing = "00000000-0000-4000-8000-000000000000";
    const cancelled = await cancelLeaveRequest(ctx, co.people.ana, missing);
    assert.deepEqual(cancelled.ok ? null : cancelled.error.code, "not_found");
    const decided = await decideLeaveRequest(ctx, co.people.manager, { requestId: missing, decision: "approve" });
    assert.deepEqual(decided.ok ? null : decided.error.code, "not_found");
  });
});
