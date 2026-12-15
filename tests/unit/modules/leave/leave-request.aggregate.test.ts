import assert from "node:assert/strict";
import { test } from "node:test";
import { type DayCount, type LeaveRequest, type SubmitFacts, cancelRequest, createDateRange, createDayCount, decideRequest, submitRequest } from "@/modules/leave/domain";

function range(start: string, end: string, portion: "full" | "am" | "pm" = "full") {
  const r = createDateRange(start, end, portion);
  assert.ok(r.ok);
  return r.value;
}
function days(n: number): DayCount {
  const d = createDayCount(n);
  assert.ok(d.ok);
  return d.value;
}
function facts(over: Partial<SubmitFacts> = {}): SubmitFacts {
  return { id: "r1", userId: "u1", leaveTypeId: "t1", range: range("2026-03-09", "2026-03-10"), days: days(2), approverId: "m1", selfApprove: false, active: [], ...over };
}
function submitted(over: Partial<SubmitFacts> = {}): LeaveRequest {
  const r = submitRequest(facts(over));
  assert.ok(r.ok);
  return r.value.request;
}

test("a submitted request is pending with its approver, and records leave.requested", () => {
  const r = submitRequest(facts());
  assert.ok(r.ok);
  assert.equal(r.value.request.status, "pending");
  assert.equal(r.value.request.approverId, "m1");
  assert.deepEqual(r.value.events.map((e) => e.type), ["leave.requested"]);
});

test("a self-approved request is approved at once and records leave.requested then leave.approved", () => {
  const r = submitRequest(facts({ selfApprove: true }));
  assert.ok(r.ok);
  assert.equal(r.value.request.status, "approved");
  assert.equal(r.value.request.approverId, null);
  assert.deepEqual(r.value.events.map((e) => e.type), ["leave.requested", "leave.approved"]);
});

test("a request with no working days is refused (zero_days)", () => {
  const r = submitRequest(facts({ days: days(0) }));
  assert.ok(!r.ok);
  assert.equal(r.error.code, "zero_days");
});

test("overlap with an active request is refused, except morning and afternoon of one date", () => {
  const taken = { range: range("2026-03-10", "2026-03-12") };
  const blocked = submitRequest(facts({ active: [taken] }));
  assert.ok(!blocked.ok);
  assert.equal(blocked.error.code, "overlapping_request");
  assert.ok(submitRequest(facts({ range: range("2026-03-13", "2026-03-13"), active: [taken] })).ok, "a different date is fine");

  const morning = { range: range("2026-03-16", "2026-03-16", "am") };
  assert.ok(submitRequest(facts({ range: range("2026-03-16", "2026-03-16", "pm"), days: days(0.5), active: [morning] })).ok);
  assert.ok(!submitRequest(facts({ range: range("2026-03-16", "2026-03-16", "am"), days: days(0.5), active: [morning] })).ok);
});

test("a pending or approved request can be cancelled and records leave.cancelled", () => {
  for (const selfApprove of [false, true]) {
    const r = cancelRequest(submitted({ selfApprove }), "2026-03-01");
    assert.ok(r.ok);
    assert.equal(r.value.request.status, "cancelled");
    assert.deepEqual(r.value.events.map((e) => e.type), ["leave.cancelled"]);
  }
});

test("approved leave of a closed year cannot be cancelled (past_year_closed)", () => {
  const past = submitted({ selfApprove: true, range: range("2025-12-01", "2025-12-02") });
  const r = cancelRequest(past, "2026-02-01");
  assert.ok(!r.ok);
  assert.equal(r.error.code, "past_year_closed");
});

test("illegal transitions are errors, not throws", () => {
  const cancelled = cancelRequest(submitted(), "2026-03-01");
  assert.ok(cancelled.ok);
  const again = cancelRequest(cancelled.value.request, "2026-03-01");
  assert.ok(!again.ok);
  assert.equal(again.error.code, "invalid_transition");
  const approveCancelled = decideRequest(cancelled.value.request, "approved");
  assert.ok(!approveCancelled.ok);
  assert.equal(approveCancelled.error.code, "invalid_transition");
});

test("a pending request is approved or rejected, once", () => {
  const approved = decideRequest(submitted(), "approved");
  assert.ok(approved.ok);
  assert.deepEqual(approved.value.events.map((e) => e.type), ["leave.approved"]);
  const rejected = decideRequest(submitted(), "rejected");
  assert.ok(rejected.ok);
  assert.deepEqual(rejected.value.events.map((e) => e.type), ["leave.rejected"]);
  assert.ok(!decideRequest(approved.value.request, "rejected").ok, "rejection after approval is not allowed");
});
