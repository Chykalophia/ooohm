import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor } from "@/domain/actor";
import { DomainError } from "@/domain/errors";
import { addLeaveForCore, REFUSED_ADD_LIMIT } from "@/modules/leave/application/add-leave-for";
import { SUBMIT_LIMIT, type SubmitLeaveInput } from "@/modules/leave/application/leave-requests";
import { attempt } from "@/shared/lib/result";
import { createOnBehalfWorld, type Member } from "../../../../support/on-behalf-world";

const company = "c1";
const actorOf = (id: string, role: "employee" | "manager" | "admin" = "employee"): Actor =>
  ({ id, companyId: company, role, source: { kind: "user", userId: id } }) as unknown as Actor;
const ana: Member = { id: "ana", name: "Ana", email: "ana@example.com", isActive: true, managerId: "manager", departmentManagerId: "head" };
const manager: Member = { id: "manager", name: "Maya", email: "maya@example.com", isActive: true, managerId: null };
const head: Member = { id: "head", name: "Hal", email: "hal@example.com", isActive: true, managerId: null };
const admin: Member = { id: "admin", name: "Adi", email: "adi@example.com", isActive: true, managerId: null };
const bo: Member = { id: "bo", name: "Bo", email: "bo@example.com", isActive: true, managerId: "admin" };
const NOW = new Date("2026-11-10T12:00:00Z");
const input: SubmitLeaveInput = { leaveTypeId: "pto", startDate: "2026-11-23", endDate: "", dayPortion: "full", note: "ignored here" };
const maya = actorOf("manager", "manager");
const adi = actorOf("admin", "admin");

type World = ReturnType<typeof createOnBehalfWorld>;
const world = (over: Partial<Parameters<typeof createOnBehalfWorld>[0]> = {}) => createOnBehalfWorld({ people: [ana, manager, head, admin, bo], ...over });
const add = (w: World, actor: Actor, userId = "ana", note: string | null = "Called in sick") =>
  attempt(() => addLeaveForCore(w.ports(actor), { actor, now: NOW, appUrl: "https://x" }, { userId, input, note }));
const codeOf = (r: Awaited<ReturnType<typeof add>>) => (r.ok ? null : r.error.code);
const refuse = (code: ConstructorParameters<typeof DomainError>[0], details?: ConstructorParameters<typeof DomainError>[2]) => () => {
  throw new DomainError(code, undefined, details);
};
const nothingWritten = (w: World) => {
  assert.equal(w.stored.size, 0);
  assert.deepEqual([w.days, w.recorded, w.refusals], [[], [], []]);
};
const shortfall = { year: 2026, requested: 5, remaining: 2, yearsSpanned: 1 };

describe("adding time off on someone's behalf, on fakes", () => {
  test("their manager adds it: locks company then person, stored as theirs and approved by the manager, both steps recorded, the person emailed", async () => {
    const w = world();
    const result = await add(w, maya);
    assert.ok(result.ok);
    const added = result.value.result;
    assert.ok(added);
    assert.deepEqual(
      [added.userId, added.status, added.approverId, added.decidedAt, added.note, added.days, added.personName],
      ["ana", "approved", "manager", NOW, "Called in sick", 5, "Ana"],
    );
    assert.deepEqual([added.startDate, added.endDate], ["2026-11-23", "2026-11-23"]);
    assert.deepEqual(w.calls, [
      "shareLockCompany",
      "lockPerson",
      "ownershipOf",
      "company",
      "countRecentRequests",
      "assess",
      "insertRequest",
      "insertRequestDays",
      "record:requested",
      "setApproved",
      "record:approved",
      "contacts",
    ]);
    assert.deepEqual(w.recorded.map((r) => [r.event, r.before?.status ?? null, r.after.status]), [
      ["requested", null, "pending"],
      ["approved", "pending", "approved"],
    ]);
    assert.deepEqual(w.days.map((d) => [d.requestId, d.charges.map((c) => c.days)]), [[added.id, [5]]]);
    const [mail, ...rest] = result.value.notify;
    assert.deepEqual(rest, []);
    assert.deepEqual([mail?.type, mail?.to], ["leave.added", "ana@example.com"]);
    const data = mail?.data as { requestId: string; recipientName: string; addedByName: string; link: string; leave: { requesterName: string; leaveTypeName: string } };
    assert.deepEqual(
      [data.requestId, data.recipientName, data.addedByName, data.link, data.leave.requesterName, data.leave.leaveTypeName],
      [added.id, "Ana", "Maya", "https://x/", "Ana", "PTO"],
    );
  });

  test("their department's manager may add it, and so may an admin for anyone", async () => {
    assert.ok((await add(world(), actorOf("head", "manager"))).ok);
    assert.ok((await add(world(), adi, "bo")).ok);
  });

  const refused: [string, Actor, string, Partial<Parameters<typeof createOnBehalfWorld>[0]>, string][] = [
    ["nobody by that id", adi, "ghost", {}, "not_found"],
    ["an inactive person", adi, "ana", { people: [{ ...ana, isActive: false }, admin] }, "not_found"],
    ["the actor themself", adi, "admin", {}, "forbidden"],
    ["an employee who does not manage them", actorOf("bo"), "ana", {}, "forbidden"],
    ["a manager of someone else", maya, "bo", {}, "forbidden"],
    ["a company that is gone", adi, "ana", { company: null }, "no_company"],
  ];
  for (const [name, actor, userId, over, code] of refused) {
    test(`${name} is refused as ${code}, before any rate limit is read, and nothing is written`, async () => {
      const w = world(over);
      assert.equal(codeOf(await add(w, actor, userId)), code);
      assert.equal(w.calls.includes("countRecentRequests"), false);
      nothingWritten(w);
    });
  }

  test(`the person's own submit limit applies: ${SUBMIT_LIMIT} recent requests refuse as rate_limited before the balance is looked at`, async () => {
    const w = world({ recentRequests: SUBMIT_LIMIT });
    assert.equal(codeOf(await add(w, adi)), "rate_limited");
    assert.equal(w.calls.includes("assess"), false);
    nothingWritten(w);
    assert.ok((await add(world({ recentRequests: SUBMIT_LIMIT - 1 }), adi)).ok);
  });

  test(`someone who may not see the balance is stopped after ${REFUSED_ADD_LIMIT} refusals, before the balance is looked at`, async () => {
    const hidden = { company: { managersSeeDetails: false } };
    const w = world({ ...hidden, recentRefusals: REFUSED_ADD_LIMIT });
    assert.equal(codeOf(await add(w, maya)), "rate_limited");
    assert.equal(w.calls.includes("assess"), false);
    nothingWritten(w);
    assert.ok((await add(world({ ...hidden, recentRefusals: REFUSED_ADD_LIMIT - 1 }), maya)).ok);
  });

  test("someone who may see the balance is never counted against the refusal limit", async () => {
    for (const actor of [adi, maya]) {
      const w = world({ recentRefusals: REFUSED_ADD_LIMIT });
      assert.ok((await add(w, actor)).ok);
      assert.equal(w.calls.includes("countRecentRefusals"), false);
    }
  });

  for (const code of ["overlapping_request", "zero_days", "leave_type_unavailable", "policy_unavailable"] as const) {
    test(`the assessment's ${code} surfaces as is, to anyone, with nothing written or audited`, async () => {
      for (const over of [{}, { company: { managersSeeDetails: false } }]) {
        const w = world({ ...over, assess: refuse(code) });
        assert.equal(codeOf(await add(w, maya)), code);
        nothingWritten(w);
      }
    });
  }

  test("a shortfall shown to someone who may see the balance names the person, and is not audited", async () => {
    const w = world({ assess: refuse("insufficient_balance", shortfall) });
    const result = await add(w, adi);
    assert.ok(!result.ok);
    assert.equal(result.error.code, "insufficient_balance");
    assert.deepEqual(result.error.details, { ...shortfall, person: "Ana" });
    nothingWritten(w);
  });

  test("a shortfall without its figures stays a bare insufficient_balance", async () => {
    const result = await add(world({ assess: refuse("insufficient_balance") }), adi);
    assert.ok(!result.ok);
    assert.deepEqual([result.error.code, result.error.details], ["insufficient_balance", undefined]);
  });

  test("a shortfall for someone who may not see the balance is audited, nothing else written, and comes back empty for the caller to refuse", async () => {
    const w = world({ company: { managersSeeDetails: false }, assess: refuse("insufficient_balance", shortfall) });
    const result = await add(w, maya);
    assert.ok(result.ok);
    assert.deepEqual(result.value, { result: null, notify: [] });
    assert.deepEqual(w.refusals, [{ subjectId: "ana", attempted: { leaveTypeId: "pto", startDate: "2026-11-23", endDate: "2026-11-23", dayPortion: "full" } }]);
    assert.equal(w.stored.size, 0);
    assert.deepEqual([w.days, w.recorded], [[], []]);
  });

  test("losing the race to approve is a conflict, after the request was recorded (the unit of work rolls it back)", async () => {
    const w = world({ loseRace: true });
    assert.equal(codeOf(await add(w, adi)), "conflict");
    assert.deepEqual(w.recorded.map((r) => r.event), ["requested"]);
    assert.equal(w.calls.includes("contacts"), false);
  });

  test("a person no longer among the contacts is not emailed", async () => {
    const result = await add(world({ notContacts: ["ana"] }), adi);
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify, []);
  });

  test("an actor no longer among the contacts still emails the person, naming nobody as the one who added it", async () => {
    const result = await add(world({ notContacts: ["admin"] }), adi);
    assert.ok(result.ok);
    assert.deepEqual(result.value.notify.map((m) => [m.type, m.to, (m.data as { addedByName: string }).addedByName]), [["leave.added", "ana@example.com", ""]]);
  });
});
