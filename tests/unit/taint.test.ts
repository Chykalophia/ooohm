import assert from "node:assert/strict";
import { test } from "node:test";
import { taintObject } from "@/lib/taint";

test("taintObject returns the same object, and does nothing where React has no taint API (unit tests run plain React)", () => {
  const user = { id: "u1", email: "a@example.com" };
  assert.equal(taintObject("never to a client", user), user);
});
