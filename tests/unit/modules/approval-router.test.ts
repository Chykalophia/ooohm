import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "@/domain/errors";
import { type ApprovalRule, approvalRuleFor, reassignApprover } from "@/modules/approvals/domain";
import { fromDomainError, ok } from "@/shared/lib/result";
import { type Scenario, createInMemoryApprovalWorld } from "../../support/approval-world";

const required = approvalRuleFor("required");
const headsUp = approvalRuleFor("heads_up");

/** The rule's decision as submit's route port takes it, with `no_approver` as an error value. */
async function decide(rule: ApprovalRule, context: Parameters<ApprovalRule["resolve"]>[0]) {
  try {
    return ok(rule.resolve(context));
  } catch (error) {
    if (error instanceof DomainError) return fromDomainError(error);
    throw error;
  }
}

async function route(scenario: Scenario, who: string, rule = required) {
  const w = createInMemoryApprovalWorld(scenario);
  const result = await decide(rule, await w.reader.load(w.requester(who)));
  return { w, result };
}

test("the manager decides; then the department's manager; then the longest-standing admin", async () => {
  const people = [{ key: "ada", role: "admin" as const }, { key: "bea", role: "admin" as const }, { key: "mia", role: "manager" as const }, { key: "dan", role: "manager" as const }];
  const departments = [{ key: "ops", managerKey: "dan" }];

  let r = await route({ people: [...people, { key: "eli", managerKey: "mia", departmentKey: "ops" }], departments }, "eli");
  assert.ok(r.result.ok);
  assert.deepEqual(r.result.value, { kind: "route", approverId: r.w.idOf("mia") });

  r = await route({ people: [...people, { key: "eli", departmentKey: "ops" }], departments }, "eli");
  assert.ok(r.result.ok);
  assert.deepEqual(r.result.value, { kind: "route", approverId: r.w.idOf("dan") });

  r = await route({ people: [...people, { key: "eli" }], departments }, "eli");
  assert.ok(r.result.ok);
  assert.deepEqual(r.result.value, { kind: "route", approverId: r.w.idOf("ada") });
});

test("a person who can self-approve is approved at once, recorded as their own decision", async () => {
  const { w, result } = await route({ people: [{ key: "ada", role: "admin" }, { key: "eli", canSelfApprove: true }] }, "eli");
  assert.ok(result.ok);
  assert.deepEqual(result.value, { kind: "auto_approve", approverId: w.idOf("eli") });
});

test("heads-up mode books at once and tells the manager", async () => {
  const { w, result } = await route({ people: [{ key: "ada", role: "admin" }, { key: "mia", role: "manager" }, { key: "eli", managerKey: "mia" }] }, "eli", headsUp);
  assert.ok(result.ok);
  assert.deepEqual(result.value, { kind: "auto_approve", approverId: w.idOf("eli"), informId: w.idOf("mia") });
});

test("nobody to approve is an error value, not a throw", async () => {
  const { result } = await route({ people: [{ key: "eli" }] }, "eli");
  assert.ok(!result.ok);
  assert.equal(result.error.code, "no_approver");
});

test("a company's only admin routes to themself", async () => {
  const { w, result } = await route({ people: [{ key: "ada", role: "admin" }] }, "ada");
  assert.ok(result.ok);
  assert.deepEqual(result.value, { kind: "route", approverId: w.idOf("ada") });
});

// Re-routing: who should hold a pending request after an admin change.
async function approverAfter(scenario: Scenario, who: string) {
  const w = createInMemoryApprovalWorld(scenario);
  return { w, approver: reassignApprover(required, await w.reader.load(w.requester(who))) };
}

test("when the approver is deactivated the request moves to the longest-standing admin", async () => {
  const before = await approverAfter({ people: [{ key: "ada", role: "admin" }, { key: "mia", role: "manager" }, { key: "eli", managerKey: "mia" }] }, "eli");
  assert.equal(before.approver, before.w.idOf("mia"));
  const after = await approverAfter({ people: [{ key: "ada", role: "admin" }, { key: "mia", role: "manager", active: false }, { key: "eli", managerKey: "mia" }] }, "eli");
  assert.equal(after.approver, after.w.idOf("ada"));
});

test("when an admin is demoted, a request routed to them moves on", async () => {
  const after = await approverAfter({ people: [{ key: "ada", role: "admin" }, { key: "bea", role: "employee" }, { key: "eli" }] }, "eli");
  assert.equal(after.approver, after.w.idOf("ada"), "bea no longer qualifies; ada does");
});

test("when the manager changes, the new manager holds it", async () => {
  const after = await approverAfter({ people: [{ key: "ada", role: "admin" }, { key: "mia", role: "manager" }, { key: "max", role: "manager" }, { key: "eli", managerKey: "max" }] }, "eli");
  assert.equal(after.approver, after.w.idOf("max"));
});

test("a request an only admin routed to themself can be taken by a second admin once there is one", async () => {
  const alone = await approverAfter({ people: [{ key: "ada", role: "admin" }] }, "ada");
  assert.equal(alone.approver, alone.w.idOf("ada"));
  const joined = await approverAfter({ people: [{ key: "ada", role: "admin" }, { key: "bea", role: "admin" }] }, "ada");
  assert.equal(joined.approver, joined.w.idOf("bea"));
});

test("re-routing never self-approves, and leaves nobody when nobody qualifies", async () => {
  const w = approverAfter({ people: [{ key: "eli", canSelfApprove: true }] }, "eli");
  assert.equal((await w).approver, null);
});
