import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Actor } from "@/domain/actor";
import { HeadsUpApprovalRule } from "@/modules/approvals/domain";
import { SUBMIT_LIMIT, submitLeaveCore } from "@/modules/leave/application/submit-leave-request";
import { attempt } from "@/shared/lib/result";
import { createSubmitWorld, type Member } from "../../../support/submit-world";

const company = "c1";
const actorOf = (id: string): Actor => ({ id, companyId: company, role: "employee", source: { kind: "user", userId: id } }) as unknown as Actor;
const ana: Member = { id: "ana", name: "Ana", email: "ana@example.com", managerId: "maya" };
const maya: Member = { id: "maya", name: "Maya", email: "maya@example.com" };
const boss: Member = { id: "boss", name: "Bo", email: "bo@example.com", role: "admin" };
const NOW = new Date("2026-11-10T12:00:00Z");
const env = (actor: Actor) => ({ actor, now: NOW, appUrl: "https://x" });
const facts = { draft: { leaveTypeId: "pto", startDate: "2026-11-23", endDate: "2026-11-25", dayPortion: "full" as const }, note: "Beach" };

function submit(world: Parameters<typeof createSubmitWorld>[0], who = "ana") {
  const w = createSubmitWorld({ leaveTypes: { pto: "PTO" }, ...world });
  const actor = actorOf(who);
  return { w, run: () => attempt(() => submitLeaveCore(w.ports(actor), env(actor), facts)) };
}
const mailOf = (notify: readonly { type: string; to: string }[]) => notify.map((n) => [n.type, n.to]);

describe("submitting a leave request, on fakes", () => {
  test("routed to the manager: stays pending, one change recorded, the manager is asked with an approve link", async () => {
    const { w, run } = submit({ people: [ana, maya], alsoOff: "Aisha is off then too." });
    const result = await run();
    assert.ok(result.ok);
    const { result: request, notify } = result.value;
    assert.equal(request.status, "pending");
    assert.equal(request.approverId, "maya");
    assert.equal(request.headsUp, false);
    assert.equal(request.note, "Beach");
    assert.deepEqual([request.startDate, request.endDate, request.days], ["2026-11-23", "2026-11-25", 3]);
    assert.deepEqual(w.stored[0]?.charges.map((c) => [c.year, c.days]), [[2026, 3]]);
    assert.deepEqual(w.recorded.map((r) => [r.event, r.before?.status ?? null, r.after.status]), [["requested", null, "pending"]]);
    assert.deepEqual(mailOf(notify), [["leave.requested", "maya@example.com"]]);
    const data = notify[0]?.data as { alsoOff: string | null; link: string; approveLink: string | null; leave: { leaveTypeName: string } };
    assert.equal(data.alsoOff, "Aisha is off then too.");
    assert.equal(data.link, "https://x/approvals");
    assert.equal(data.approveLink, `https://x/approve/${request.id}.maya`);
  });

  test("locks the company, then the requester, counts recent requests, then assesses: the order every service locks in", async () => {
    const { w, run } = submit({ people: [ana, maya] });
    assert.ok((await run()).ok);
    assert.deepEqual(w.calls, ["shareLockCompany", "lockRequester", "countRecentRequests", "assess", "companySettings", "route", "insertRequest"]);
  });

  test("without a link key the request email carries no approve link", async () => {
    const { run } = submit({ people: [ana, maya], noLinkKey: true });
    const result = await run();
    assert.ok(result.ok);
    assert.equal((result.value.notify[0]?.data as { approveLink: string | null }).approveLink, null);
  });

  test("self-approval approves on the spot, decided by the requester now, and tells only the requester", async () => {
    const { w, run } = submit({ people: [{ ...ana, canSelfApprove: true }, maya] });
    const result = await run();
    assert.ok(result.ok);
    const { result: request, notify } = result.value;
    assert.equal(request.status, "approved");
    assert.equal(request.approverId, "ana");
    assert.equal(request.decidedAt, NOW);
    assert.equal(request.headsUp, false);
    assert.deepEqual(w.recorded.map((r) => [r.event, r.before?.status ?? null, r.after.status]), [
      ["requested", null, "pending"],
      ["approved", "pending", "approved"],
    ]);
    assert.deepEqual(mailOf(notify), [["leave.approved", "ana@example.com"]]);
    assert.equal((notify[0]?.data as { link: string }).link, "https://x/");
  });

  test("in heads-up mode the time off is booked, the requester is told it is booked and the manager gets a heads-up", async () => {
    const { w, run } = submit({ people: [ana, maya], settings: { approvalMode: "heads_up" }, alsoOff: "Aisha is off then too." });
    const result = await run();
    assert.ok(result.ok);
    const { result: request, notify } = result.value;
    assert.equal(request.status, "approved");
    assert.equal(request.approverId, "ana");
    assert.equal(request.headsUp, true);
    assert.deepEqual(w.recorded.map((r) => r.event), ["requested", "approved"]);
    assert.deepEqual(mailOf(notify), [
      ["leave.booked", "ana@example.com"],
      ["leave.heads_up", "maya@example.com"],
    ]);
    assert.deepEqual(notify.map((n) => (n.data as { link: string }).link), ["https://x/", "https://x/calendar"]);
    assert.equal((notify[1]?.data as { alsoOff: string | null }).alsoOff, "Aisha is off then too.");
  });

  test("in heads-up mode with nobody to tell, the time off is still booked and only the requester hears", async () => {
    const { run } = submit({ people: [{ ...ana, managerId: null }], settings: { approvalMode: "heads_up" } });
    const result = await run();
    assert.ok(result.ok);
    assert.equal(result.value.result.headsUp, true);
    assert.deepEqual(mailOf(result.value.notify), [["leave.booked", "ana@example.com"]]);
  });

  test("a given rule replaces the company's approval mode", async () => {
    const { run } = submit({ people: [ana, maya], rule: new HeadsUpApprovalRule() });
    const result = await run();
    assert.ok(result.ok);
    assert.equal(result.value.result.headsUp, true);
    assert.deepEqual(mailOf(result.value.notify), [
      ["leave.booked", "ana@example.com"],
      ["leave.heads_up", "maya@example.com"],
    ]);
  });

  test("an admin with nobody else to ask is routed to themself: pending, and nobody is emailed", async () => {
    const { w, run } = submit({ people: [{ ...boss, managerId: null }] }, "boss");
    const result = await run();
    assert.ok(result.ok);
    assert.equal(result.value.result.status, "pending");
    assert.equal(result.value.result.approverId, "boss");
    assert.deepEqual(result.value.notify, []);
    assert.deepEqual(w.recorded.map((r) => r.event), ["requested"]);
  });

  test("without a manager the request goes to the admin", async () => {
    const { run } = submit({ people: [{ ...ana, managerId: null }, boss] });
    const result = await run();
    assert.ok(result.ok);
    assert.deepEqual(mailOf(result.value.notify), [["leave.requested", "bo@example.com"]]);
  });

  test(`${SUBMIT_LIMIT - 1} recent requests still leave room for one more`, async () => {
    const { run } = submit({ people: [ana, maya], recent: SUBMIT_LIMIT - 1 });
    assert.ok((await run()).ok);
  });

  const refused: [string, Parameters<typeof createSubmitWorld>[0], string, string[]][] = [
    ["an inactive requester", { people: [{ ...ana, isActive: false }, maya] }, "forbidden", ["shareLockCompany", "lockRequester"]],
    ["a requester who is gone", { people: [maya] }, "forbidden", ["shareLockCompany", "lockRequester"]],
    [
      `a requester with ${SUBMIT_LIMIT} recent requests`,
      { people: [ana, maya], recent: SUBMIT_LIMIT },
      "rate_limited",
      ["shareLockCompany", "lockRequester", "countRecentRequests"],
    ],
    [
      "a request the balance cannot cover",
      { people: [ana, maya], assessFails: "insufficient_balance" },
      "insufficient_balance",
      ["shareLockCompany", "lockRequester", "countRecentRequests", "assess"],
    ],
    [
      "a company that is gone",
      { people: [ana, maya], settings: null },
      "no_company",
      ["shareLockCompany", "lockRequester", "countRecentRequests", "assess", "companySettings"],
    ],
    [
      "a request nobody can approve",
      { people: [{ ...ana, managerId: null }] },
      "no_approver",
      ["shareLockCompany", "lockRequester", "countRecentRequests", "assess", "companySettings", "route"],
    ],
  ];
  for (const [name, world, code, calls] of refused) {
    test(`${name} is refused as ${code}: nothing is stored, recorded or mailed`, async () => {
      const { w, run } = submit(world);
      const result = await run();
      assert.equal(result.ok ? null : result.error.code, code);
      assert.deepEqual(w.calls, calls);
      assert.equal(w.stored.length, 0);
      assert.equal(w.recorded.length, 0);
    });
  }

  test("losing the race to approve is a conflict thrown after the insert, so the unit of work rolls back and no mail goes out", async () => {
    const { w, run } = submit({ people: [{ ...ana, canSelfApprove: true }], loseRace: true });
    const result = await run();
    assert.equal(result.ok ? null : result.error.code, "conflict");
    assert.deepEqual(w.recorded.map((r) => r.event), ["requested"]);
  });
});
