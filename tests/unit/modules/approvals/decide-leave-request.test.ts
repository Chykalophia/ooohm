import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor } from "@/domain/actor";
import { decideLeaveCore } from "@/modules/approvals/application/decide-leave-request";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { attempt } from "@/shared/lib/result";
import { createDecideWorld, type Person } from "../../../support/decide-world";

const company = "c1";
const actorOf = (id: string, role: "employee" | "manager" | "admin" = "employee"): Actor =>
  ({ id, companyId: company, role, source: { kind: "user", userId: id } }) as unknown as Actor;
const ana: Person = { id: "ana", name: "Ana", email: "ana@example.com" };
const manager: Person = { id: "manager", name: "Maya", email: "maya@example.com" };
const admin: Person = { id: "admin", name: "Adi", email: "adi@example.com" };
const NOW = new Date("2026-11-10T12:00:00Z");
const env = (actor: Actor) => ({ actor, now: NOW, appUrl: "https://x" });

const base = {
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
};

async function setup(over: Partial<StoredLeaveRequest> = {}, picks: Record<string, string | null> = { ana: "manager" }, people = [ana, manager, admin]) {
  const w = createDecideWorld({ people, leaveTypes: { pto: "PTO" }, picks });
  const stored = await w.requests.insert({ ...base, ...over });
  return { w, stored };
}
const decide = (w: ReturnType<typeof createDecideWorld>, actor: Actor, id: string, over: { to?: "approved" | "rejected"; reason?: string | null; assignedTo?: string } = {}) =>
  attempt(() => decideLeaveCore(w.ports(actor), env(actor), { requestId: id, to: over.to ?? "approved", reason: over.reason ?? null, assignedTo: over.assignedTo }));

describe("deciding a leave request, on fakes", () => {
  test("the assigned approver approves: the request is approved, one change is recorded, and the requester is told", async () => {
    const { w, stored } = await setup();
    const result = await decide(w, actorOf("manager", "manager"), stored.id);
    assert.ok(result.ok);
    assert.equal(result.value.result.status, "approved");
    assert.equal(result.value.result.decidedAt?.toISOString(), NOW.toISOString());
    assert.deepEqual(w.recorded.map((r) => [r.event, r.before.status, r.after.status]), [["approved", "pending", "approved"]]);
    assert.deepEqual(result.value.notify.map((n) => [n.type, n.to]), [["leave.approved", "ana@example.com"]]);
  });

  test("rejecting keeps the reason for the requester's email", async () => {
    const { w, stored } = await setup();
    const result = await decide(w, actorOf("manager", "manager"), stored.id, { to: "rejected", reason: "Busy week" });
    assert.ok(result.ok);
    const [mail] = result.value.notify;
    assert.equal(mail?.type, "leave.rejected");
    assert.equal((mail?.data as { reason: string | null }).reason, "Busy week");
    assert.equal((await w.requests.find(company, stored.id))?.decisionNote, "Busy week");
  });

  test("an admin may decide a request assigned to someone else", async () => {
    const { w, stored } = await setup();
    const result = await decide(w, actorOf("admin", "admin"), stored.id);
    assert.ok(result.ok);
  });

  const refused: [string, () => ReturnType<typeof setup>, Actor, string, { assignedTo?: string }?][] = [
    ["an employee who is not the approver", () => setup(), actorOf("bo"), "forbidden"],
    ["an approver the rule no longer picks", () => setup({}, { ana: "someone-else" }), actorOf("manager", "manager"), "forbidden"],
    ["deciding one's own request", () => setup({ userId: "manager", approverId: "manager" }, { manager: "manager" }), actorOf("manager", "manager"), "forbidden"],
    ["an approve link for someone else", () => setup(), actorOf("admin", "admin"), "forbidden", { assignedTo: "manager" }],
    ["an approve link when the request is assigned to another", () => setup({ approverId: "admin" }), actorOf("manager", "manager"), "forbidden", { assignedTo: "manager" }],
    ["an already decided request", () => setup({ status: "approved" }), actorOf("manager", "manager"), "invalid_transition"],
  ];
  for (const [name, make, actor, code, extra] of refused) {
    test(`${name} is refused as ${code}, and nothing is recorded`, async () => {
      const { w, stored } = await make();
      const result = await decide(w, actor, stored.id, extra);
      assert.equal(result.ok ? null : result.error.code, code);
      assert.equal(w.recorded.length, 0);
    });
  }

  test("a request that does not exist is not_found", async () => {
    const { w } = await setup();
    const result = await decide(w, actorOf("admin", "admin"), "nope");
    assert.equal(result.ok ? null : result.error.code, "not_found");
  });

  test("an approve link decides only while the request is still assigned to that person", async () => {
    const { w, stored } = await setup();
    const result = await decide(w, actorOf("manager", "manager"), stored.id, { assignedTo: "manager" });
    assert.ok(result.ok);
  });

  test("a deactivated requester gets no email, but the decision stands", async () => {
    const { w, stored } = await setup({}, { ana: "manager" }, [{ ...ana, isActive: false }, manager, admin]);
    const result = await decide(w, actorOf("manager", "manager"), stored.id);
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify, []);
    assert.equal(w.recorded.length, 1);
  });
});
