import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor } from "@/domain/actor";
import { cancelLeaveCore } from "@/modules/leave/application/cancel-leave-request";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { attempt } from "@/shared/lib/result";
import { createCancelWorld } from "../../../../support/cancel-world";

const company = "c1";
const actorOf = (id: string): Actor => ({ id, companyId: company, role: "employee", source: { kind: "user", userId: id } }) as unknown as Actor;
const ana = { id: "ana", name: "Ana", email: "ana@example.com" };
const manager = { id: "manager", name: "Maya", email: "maya@example.com" };
const NOW = new Date("2026-11-10T12:00:00Z");
const env = (actor: Actor) => ({ actor, now: NOW, appUrl: "https://x" });

const request = (over: Partial<StoredLeaveRequest> = {}) => ({
  companyId: company,
  userId: "ana",
  leaveTypeId: "pto",
  startDate: "2026-11-23",
  endDate: "2026-11-27",
  dayPortion: "full" as const,
  days: 4,
  note: null,
  status: "pending" as const,
  approverId: "manager",
  ...over,
});

async function setup(over: Partial<StoredLeaveRequest> = {}, world: Parameters<typeof createCancelWorld>[0] = { people: [ana, manager] }) {
  const w = createCancelWorld({ leaveTypes: { pto: "PTO" }, ...world });
  const stored = await w.requests.insert(request(over));
  return { w, stored };
}

describe("cancelling a leave request, on fakes", () => {
  test("the requester cancels: the request is cancelled, one change is recorded, and both people are told", async () => {
    const { w, stored } = await setup();
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
    assert.ok(result.ok);
    assert.equal(result.value.result.status, "cancelled");
    assert.equal(w.recorded.length, 1);
    assert.deepEqual(w.recorded.map((r) => [r.before.status, r.after.status]), [["pending", "cancelled"]]);
    assert.deepEqual(result.value.notify.map((n) => [n.type, n.to]), [
      ["leave.cancelled_requester", "ana@example.com"],
      ["leave.cancelled_approver", "maya@example.com"],
    ]);
  });

  test("a self-approved request tells nobody else", async () => {
    const { w, stored } = await setup({ status: "approved", approverId: "ana" });
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify.map((n) => n.type), ["leave.cancelled_requester"]);
  });

  test("in heads-up mode a self-booked request tells whoever was told, not the requester's own id", async () => {
    const { w, stored } = await setup(
      { status: "approved", approverId: "ana" },
      { people: [ana, manager], settings: { timezone: "UTC", approvalMode: "heads_up" }, told: { ana: "manager" } },
    );
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify.map((n) => [n.type, n.to]), [
      ["leave.cancelled_requester", "ana@example.com"],
      ["leave.cancelled_approver", "maya@example.com"],
    ]);
  });

  test("a deactivated approver is not emailed", async () => {
    const { w, stored } = await setup({}, { people: [ana, { ...manager, isActive: false }] });
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify.map((n) => n.type), ["leave.cancelled_requester"]);
  });

  const refused: [string, Partial<StoredLeaveRequest>, string, string][] = [
    ["someone else's request", {}, "forbidden", "manager"],
    ["an already cancelled request", { status: "cancelled" }, "invalid_transition", "ana"],
    ["a rejected request", { status: "rejected" }, "invalid_transition", "ana"],
    ["approved leave of a closed year", { status: "approved", startDate: "2025-12-22", endDate: "2025-12-31" }, "past_year_closed", "ana"],
    ["approved leave that is over", { status: "approved", startDate: "2026-11-02", endDate: "2026-11-06" }, "leave_taken", "ana"],
  ];
  for (const [name, over, code, who] of refused) {
    test(`${name} is refused as ${code}, and nothing is recorded`, async () => {
      const { w, stored } = await setup(over);
      const actor = actorOf(who);
      const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
      assert.equal(result.ok ? null : result.error.code, code);
      assert.equal(w.recorded.length, 0);
      assert.equal((await w.requests.find(company, stored.id))?.status, over.status ?? "pending");
    });
  }

  test("a request that does not exist is not_found", async () => {
    const { w } = await setup();
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), "nope"));
    assert.equal(result.ok ? null : result.error.code, "not_found");
  });

  test("a company that is gone is no_company", async () => {
    const { w, stored } = await setup({}, { people: [ana], settings: null });
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
    assert.equal(result.ok ? null : result.error.code, "no_company");
  });

  test("losing the race to another change is a conflict, and nothing is recorded", async () => {
    const { w, stored } = await setup({}, { people: [ana, manager], loseRace: true });
    const actor = actorOf("ana");
    const result = await attempt(() => cancelLeaveCore(w.ports(actor), env(actor), stored.id));
    assert.equal(result.ok ? null : result.error.code, "conflict");
    assert.equal(w.recorded.length, 0);
  });
});
