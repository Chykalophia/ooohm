import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor } from "@/domain/actor";
import { removeLeaveCore } from "@/modules/leave/application/remove-leave-for";
import type { StoredLeaveRequest } from "@/modules/leave/ports";
import { attempt } from "@/shared/lib/result";
import { createRemoveWorld, type Member } from "../../../../support/remove-world";

const company = "c1";
const actorOf = (id: string, role: "employee" | "manager" | "admin" = "employee"): Actor =>
  ({ id, companyId: company, role, source: { kind: "user", userId: id } }) as unknown as Actor;
const ana: Member = { id: "ana", name: "Ana", email: "ana@example.com", isActive: true, managerId: "manager" };
const manager: Member = { id: "manager", name: "Maya", email: "maya@example.com", isActive: true, managerId: null };
const admin: Member = { id: "admin", name: "Adi", email: "adi@example.com", isActive: true, managerId: null };
const NOW = new Date("2026-11-10T12:00:00Z");
const env = (actor: Actor) => ({ actor, now: NOW, appUrl: "https://x" });

const approved = {
  companyId: company,
  userId: "ana",
  leaveTypeId: "pto",
  startDate: "2026-11-02",
  endDate: "2026-11-06",
  dayPortion: "full" as const,
  days: 5,
  note: null,
  status: "approved" as const,
  approverId: "manager",
};

async function setup(over: Partial<StoredLeaveRequest> = {}, world: Partial<Parameters<typeof createRemoveWorld>[0]> = {}) {
  const w = createRemoveWorld({ people: [ana, manager, admin], leaveTypes: { pto: "PTO" }, ...world });
  const stored = await w.requests.insert({ ...approved, ...over });
  return { w, stored };
}
const remove = (w: ReturnType<typeof createRemoveWorld>, actor: Actor, id: string, reason = "Entered twice") =>
  attempt(() => removeLeaveCore(w.ports(actor), env(actor), { requestId: id, reason }));

describe("removing someone's leave to correct the record, on fakes", () => {
  test("their manager removes approved leave, even when it is over: cancelled with the reason, one change recorded, the person emailed", async () => {
    const { w, stored } = await setup();
    const result = await remove(w, actorOf("manager", "manager"), stored.id);
    assert.ok(result.ok);
    assert.equal(result.value.result.status, "cancelled");
    assert.equal(result.value.result.decisionNote, "Entered twice");
    assert.equal(w.recorded.length, 1);
    const [mail] = result.value.notify;
    assert.deepEqual([mail?.type, mail?.to], ["leave.removed", "ana@example.com"]);
    assert.equal((mail?.data as { removedByName: string }).removedByName.includes("Maya"), true);
    assert.equal((mail?.data as { reason: string }).reason, "Entered twice");
  });

  test("an admin may remove anyone's, and leave from last year re-carries into this one", async () => {
    const { w, stored } = await setup({ startDate: "2025-12-29", endDate: "2026-01-02" });
    const result = await remove(w, actorOf("admin", "admin"), stored.id);
    assert.ok(result.ok);
    assert.deepEqual(w.recarried.map((r) => [r.personId, r.requestId]), [["ana", stored.id]]);
  });

  test("leave wholly inside this year re-carries nothing", async () => {
    const { w, stored } = await setup();
    await remove(w, actorOf("admin", "admin"), stored.id);
    assert.deepEqual(w.recarried, []);
  });

  test("a deactivated person is not emailed, and nothing is re-carried for them", async () => {
    const { w, stored } = await setup({ startDate: "2025-12-29", endDate: "2026-01-02" }, { people: [{ ...ana, isActive: false }, manager, admin] });
    const result = await remove(w, actorOf("admin", "admin"), stored.id);
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify, []);
    assert.deepEqual(w.recarried, []);
  });

  const refused: [string, Partial<StoredLeaveRequest>, Actor, string][] = [
    ["the person themself", {}, actorOf("ana"), "forbidden"],
    ["an employee who does not manage them", {}, actorOf("bo"), "forbidden"],
    ["a pending request", { status: "pending" }, actorOf("manager", "manager"), "invalid_transition"],
    ["a cancelled request", { status: "cancelled" }, actorOf("manager", "manager"), "invalid_transition"],
    ["approved leave of a closed year", { startDate: "2025-12-22", endDate: "2025-12-31" }, actorOf("manager", "manager"), "past_year_closed"],
  ];
  for (const [name, over, actor, code] of refused) {
    test(`${name} is refused as ${code}, and nothing is recorded`, async () => {
      const { w, stored } = await setup(over);
      const result = await remove(w, actor, stored.id);
      assert.equal(result.ok ? null : result.error.code, code);
      assert.equal(w.recorded.length, 0);
    });
  }

  test("a request that does not exist is not_found", async () => {
    const { w } = await setup();
    assert.equal((await remove(w, actorOf("admin", "admin"), "nope")).ok, false);
  });

  test("a company that is gone is no_company, and losing a race is a conflict", async () => {
    const gone = await setup({}, { company: null });
    const a = await remove(gone.w, actorOf("admin", "admin"), gone.stored.id);
    assert.equal(a.ok ? null : a.error.code, "no_company");
    const raced = await setup({}, { loseRace: true });
    const b = await remove(raced.w, actorOf("admin", "admin"), raced.stored.id);
    assert.equal(b.ok ? null : b.error.code, "conflict");
    assert.equal(raced.w.recorded.length, 0);
  });
});
