import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "@/domain/errors";
import { err, fromDomainError, isOk, isServiceResult, map, ok } from "@/shared/lib/result";

test("ok and err construct discriminated service results", () => {
  assert.deepEqual(ok(3), { ok: true, value: 3 });
  assert.deepEqual(err({ code: "not_found", message: "Missing" }), { ok: false, error: { code: "not_found", message: "Missing" } });
  assert.equal(isOk(ok(3)), true);
  assert.equal(isOk(err({ code: "not_found", message: "Missing" })), false);
  assert.equal(isServiceResult({ ok: true }), false);
  assert.equal(isServiceResult(ok(3)), true);
});

test("map transforms only a successful value", () => {
  assert.deepEqual(map(ok(3), (value) => String(value)), ok("3"));
  const failure = err({ code: "not_found" as const, message: "Missing" });
  assert.equal(map(failure, String), failure);
});

test("fromDomainError converts expected failures and rethrows unknown errors", () => {
  assert.deepEqual(fromDomainError(new DomainError("not_found", "Missing")), err({ code: "not_found", message: "Missing" }));
  assert.throws(() => fromDomainError(new Error("bug")), /bug/);
});
