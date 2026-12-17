import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCompanyId, parseLeaveRequestId, parseUserId, type CompanyId } from "@/shared/kernel/ids";

const uuid = "6a83a874-8f02-4ab7-b817-c8ab7d883e24";

test("branded ids parse canonical UUID strings and refuse malformed values", () => {
  assert.equal(parseCompanyId(uuid), uuid);
  assert.equal(parseUserId(uuid), uuid);
  assert.equal(parseLeaveRequestId(uuid), uuid);
  assert.equal(parseUserId("not-a-uuid"), null);
  assert.equal(parseCompanyId(null), null);
});

test("different id brands cannot be mixed", () => {
  const user = parseUserId(uuid);
  assert.ok(user);
  const acceptsCompany = (id: CompanyId) => id;
  // @ts-expect-error A user id is not a company id.
  acceptsCompany(user);
});
