import assert from "node:assert/strict";
import { test } from "node:test";
import { createSequenceIdGenerator, createUuidIdGenerator } from "@/shared/kernel/id-generator";

test("UUID id generator returns UUIDs", () => {
  assert.match(createUuidIdGenerator().next(), /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test("sequence id generator returns supplied ids in order", () => {
  const ids = createSequenceIdGenerator(["first", "second"]);
  assert.equal(ids.next(), "first");
  assert.equal(ids.next(), "second");
});
