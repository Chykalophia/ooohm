import assert from "node:assert/strict";
import { test } from "node:test";
import { byUser } from "@/domain/change-source";
import {
  LEAVE_EVENT_TYPES,
  LEAVE_REASSIGNED_EVENT_TYPE,
  LEAVE_RECOUNTED_EVENT_TYPE,
  type LeaveReassignedPayload,
  type LeaveRecountedPayload,
  leaveEventPayload,
} from "@/domain/events";
import type { CalendarDate } from "@/domain/calendar-date";
import { type LeaveRequest, type SubmitFacts, cancelRequest, createDateRange, createDayCount, decideRequest, submitRequest } from "@/modules/leave/domain";

/**
 * The `leave.*` events are a public contract (docs/api.md): webhooks and adapters read these
 * fields. Add fields; never rename, retype or remove one. A failure here is the contract
 * breaking, not a snapshot to refresh.
 */
const range = createDateRange("2026-03-09", "2026-03-10");
const dayCount = createDayCount(2);
if (!range.ok || !dayCount.ok) throw new Error("fixture");
const facts = (over: Partial<SubmitFacts> = {}): SubmitFacts => ({ id: "r1", userId: "u1", leaveTypeId: "t1", range: range.value, days: dayCount.value, approverId: "m1", selfApprove: false, active: [], ...over });
const pendingOne = (): LeaveRequest => {
  const r = submitRequest(facts());
  if (!r.ok) throw new Error("fixture");
  return r.value.request;
};
const self = (): LeaveRequest => {
  const r = submitRequest(facts({ selfApprove: true }));
  if (!r.ok) throw new Error("fixture");
  return r.value.request;
};

const request = {
  id: "11111111-1111-4111-8111-111111111111",
  userId: "user-1",
  leaveTypeId: "22222222-2222-4222-8222-222222222222",
  startDate: "2026-03-09" as CalendarDate,
  endDate: "2026-03-10" as CalendarDate,
  dayPortion: "full" as const,
  days: 2,
  status: "pending" as const,
};

test("the aggregate records events under the published names", () => {
  const types = [submitRequest(facts({ selfApprove: true })), cancelRequest(self(), "2026-03-01"), decideRequest(pendingOne(), "rejected")].flatMap((r) => (r.ok ? r.value.events.map((e) => e.type) : []));
  assert.deepEqual(types, [LEAVE_EVENT_TYPES.requested, LEAVE_EVENT_TYPES.approved, LEAVE_EVENT_TYPES.cancelled, LEAVE_EVENT_TYPES.rejected]);
});

test("the event type names are the published ones", () => {
  assert.deepEqual({ ...LEAVE_EVENT_TYPES }, { requested: "leave.requested", approved: "leave.approved", rejected: "leave.rejected", cancelled: "leave.cancelled" });
  assert.equal(LEAVE_REASSIGNED_EVENT_TYPE, "leave.reassigned");
  assert.equal(LEAVE_RECOUNTED_EVENT_TYPE, "leave.recounted");
});

test("a leave.* payload carries exactly these fields, with a person's attribution", () => {
  assert.deepEqual(leaveEventPayload(request, byUser("user-1")), {
    requestId: request.id,
    userId: "user-1",
    leaveTypeId: request.leaveTypeId,
    startDate: "2026-03-09",
    endDate: "2026-03-10",
    dayPortion: "full",
    days: 2,
    status: "pending",
    actorId: "user-1",
    actor: { type: "user", id: "user-1" },
  });
});

test("attribution names the API key and the sync a change came through", () => {
  const viaSync = leaveEventPayload(request, { kind: "user", userId: "admin-1", via: "adapter_sync:x" });
  assert.deepEqual(viaSync.actor, { type: "user", id: "admin-1", via: "adapter_sync:x" });
  assert.equal(viaSync.actorId, "admin-1");
});

test("leave.recounted and leave.reassigned add to the leave fields; they never replace them", () => {
  const base = leaveEventPayload(request, byUser("admin-1"));
  const recounted: LeaveRecountedPayload = { ...base, previousDays: 3 };
  const reassigned: LeaveReassignedPayload = { ...base, previousApproverId: "m1", approverId: null };
  for (const payload of [recounted, reassigned]) {
    for (const key of Object.keys(base)) assert.ok(key in payload, `${key} is still in the payload`);
  }
  assert.deepEqual(Object.keys(recounted).sort(), [...Object.keys(base), "previousDays"].sort());
  assert.deepEqual(Object.keys(reassigned).sort(), [...Object.keys(base), "approverId", "previousApproverId"].sort());
});
