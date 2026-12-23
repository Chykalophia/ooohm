import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { axisTicks, niceCeil } from "@/components/charts/axis";

describe("chart axis", () => {
  test("rounds up to a top whose middle tick is a whole number", () => {
    assert.equal(niceCeil(0), 4);
    assert.equal(niceCeil(4.5), 6);
    assert.equal(niceCeil(8), 8);
    assert.equal(niceCeil(23), 30, "25 would put 12.5 in the middle");
    assert.equal(niceCeil(106.5), 150);
    assert.equal(niceCeil(149.5), 150);
    for (let n = 0.5; n <= 600; n += 0.5) {
      const top = niceCeil(n);
      assert.ok(top >= n, `${top} is below ${n}`);
      assert.ok(Number.isInteger(top / 2), `${top} for ${n} has a half in the middle`);
    }
  });

  test("labels the top, the middle and zero", () => {
    assert.deepEqual(axisTicks(30), [30, 15, 0]);
  });
});
