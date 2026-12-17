import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ApprovalWorld, Scenario } from "./approval-world";

/**
 * Behaviour every `ApprovalContextReader` has: who is the requester's manager, their
 * department's manager, and the company's active admins. Run against the in-memory world
 * (unit) and the Drizzle reader (integration).
 */
export function approvalContextReaderContract(name: string, make: (scenario: Scenario) => Promise<ApprovalWorld>, options: { skip?: string | false } = {}) {
  describe(`${name}: the approval context reader contract`, { skip: options.skip ?? false }, () => {
    test("the manager and the department's manager are found; admins are the active ones, longest-standing first", async () => {
      const w = await make({
        people: [{ key: "ada", role: "admin" }, { key: "bea", role: "admin" }, { key: "cy", role: "admin", active: false }, { key: "mia", role: "manager" }, { key: "dan", role: "manager" }, { key: "eli", managerKey: "mia", departmentKey: "ops" }],
        departments: [{ key: "ops", managerKey: "dan" }],
      });
      const ctx = await w.reader.load(w.requester("eli"));
      assert.equal(ctx.requester.id, w.idOf("eli"));
      assert.equal(ctx.manager?.id, w.idOf("mia"));
      assert.equal(ctx.departmentManager?.id, w.idOf("dan"));
      assert.deepEqual(ctx.admins.map((a) => a.id), [w.idOf("ada"), w.idOf("bea")]);
    });

    test("no manager and no department manager read as null", async () => {
      const w = await make({ people: [{ key: "ada", role: "admin" }, { key: "eli" }] });
      const ctx = await w.reader.load(w.requester("eli"));
      assert.equal(ctx.manager, null);
      assert.equal(ctx.departmentManager, null);
    });

    test("an inactive manager is still reported, as inactive, for the rule to skip", async () => {
      const w = await make({ people: [{ key: "ada", role: "admin" }, { key: "mia", role: "manager", active: false }, { key: "eli", managerKey: "mia" }] });
      const ctx = await w.reader.load(w.requester("eli"));
      assert.equal(ctx.manager?.id, w.idOf("mia"));
      assert.equal(ctx.manager?.isActive, false);
    });

    test("being your own manager, or your own department's manager, is ignored", async () => {
      const w = await make({
        people: [{ key: "ada", role: "admin" }, { key: "mia", role: "manager", managerKey: "mia", departmentKey: "ops" }],
        departments: [{ key: "ops", managerKey: "mia" }],
      });
      const ctx = await w.reader.load(w.requester("mia"));
      assert.equal(ctx.manager, null);
      assert.equal(ctx.departmentManager, null);
    });
  });
}
