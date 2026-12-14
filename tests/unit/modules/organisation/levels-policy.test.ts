import assert from "node:assert/strict";
import { test } from "node:test";
import { canManageLevels } from "@/modules/organisation/domain/levels-policy";

test("only admins manage levels", () => {
  assert.equal(canManageLevels({ role: "admin" }), true);
  assert.equal(canManageLevels({ role: "manager" }), false);
  assert.equal(canManageLevels({ role: "employee" }), false);
});
