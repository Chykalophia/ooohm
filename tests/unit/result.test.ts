import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "@/domain/errors";
import { err, fromDomainError, isOk, isServiceResult, map, ok, type ServiceResult } from "@/shared/lib/result";
import { runActionWith } from "@/app/_lib/run-action";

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

test("only results made by ok and err count: a value shaped like one does not", () => {
  assert.equal(isServiceResult({ ok: true, value: 3 }), false, "a look-alike success");
  assert.equal(isServiceResult({ ok: false, error: { code: "not_found", message: "Missing" } }), false, "a look-alike failure");
  assert.equal(isServiceResult(JSON.parse(JSON.stringify(ok(3)))), false, "a result's JSON is plain data");
  assert.equal(isServiceResult(map(ok(3), String)), true);
  assert.equal(isServiceResult(map(err({ code: "not_found", message: "Missing" }), String)), true);
});

test("a copy of a result, or an object given a real result's keys, is not a result", () => {
  const real = err({ code: "not_found", message: "Missing" });
  const forged: Record<PropertyKey, unknown> = { ok: true, value: "forged" };
  for (const key of Object.getOwnPropertySymbols(real)) forged[key] = (real as unknown as Record<PropertyKey, unknown>)[key];
  assert.equal(isServiceResult(forged), false, "symbols copied from a real result");
  assert.equal(isServiceResult({ ...real }), false, "a spread copy");
  assert.equal(isServiceResult(structuredClone(real)), false, "a structured clone");
  assert.equal(isServiceResult(real), true);
});

test("the action runner unwraps real results; a look-alike is data inside ok() and a failure on its own", async () => {
  assert.equal(await runActionWith("t", async () => ok("done")), "done");
  const lookAlike = { ok: false, error: { code: "forbidden", message: "not a failure, just data" } };
  assert.deepEqual(await runActionWith("t", async () => ok(lookAlike)), lookAlike);
  // Only a type escape returns one bare; it is never read as a refusal.
  assert.deepEqual(await runActionWith("t", async () => lookAlike as unknown as ServiceResult<string>), {
    status: "error",
    message: "Something went wrong. Try again in a moment.",
  });
  assert.deepEqual(await runActionWith("t", async () => err({ code: "not_found", message: "Missing" }), { not_found: "Gone." }), {
    status: "error",
    message: "Gone.",
  });
});
