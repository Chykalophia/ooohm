import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "@/domain/errors";
import { attempt, unwrap } from "@/shared/lib/result";

test("attempt turns a thrown DomainError into an err, keeping its code, message and details", async () => {
  const result = await attempt(async () => {
    throw new DomainError("invalid_input", "Say why.", { field: "reason" });
  });
  assert.deepEqual(result, {
    ok: false,
    error: { code: "invalid_input", message: "Say why.", details: { field: "reason" } },
  });
});

test("attempt wraps a value in ok, and lets an unexpected error through", async () => {
  assert.deepEqual(await attempt(async () => 7), { ok: true, value: 7 });
  await assert.rejects(attempt(async () => { throw new TypeError("boom"); }), TypeError);
});

test("unwrap returns the value of an ok and throws the DomainError an err came from", async () => {
  assert.equal(unwrap(await attempt(async () => "fine")), "fine");
  const failed = await attempt(async () => { throw new DomainError("conflict"); });
  assert.throws(() => unwrap(failed), (e: unknown) => e instanceof DomainError && e.code === "conflict");
});
