import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AllowanceStore } from "@/modules/balances/ports";

export interface AllowanceWorld {
  store: AllowanceStore;
  userId: string;
  otherUserId: string;
  leaveTypeId: string;
  otherLeaveTypeId: string;
}

/** Behaviour every `AllowanceStore` has; run on the in-memory fake (unit) and Drizzle (integration). */
export function allowanceStoreContract(name: string, make: () => Promise<AllowanceWorld>, options: { skip?: string | false } = {}) {
  describe(`${name}: the allowance store contract`, { skip: options.skip ?? false }, () => {
    test("only missing rows are created; existing ones are left as they were", async () => {
      const w = await make();
      const first = await w.store.insertMissing([{ userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2026, days: 25 }]);
      assert.equal(first.length, 1);
      assert.deepEqual([first[0]?.days, first[0]?.carriedOverDays, first[0]?.adjustmentDays], [25, 0, 0]);
      const again = await w.store.insertMissing([
        { userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2026, days: 99 },
        { userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2027, days: 25, carriedOverDays: 3 },
      ]);
      assert.deepEqual(again.map((r) => [r.year, r.days, r.carriedOverDays]), [[2027, 25, 3]], "2026 existed, so only 2027 is new");
      assert.equal((await w.store.find({ userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2026 }))?.days, 25);
      assert.equal(await w.store.find({ userId: w.otherUserId, leaveTypeId: w.leaveTypeId, year: 2026 }), undefined);
    });

    test("carried-over days change on that row only", async () => {
      const w = await make();
      const [row] = await w.store.insertMissing([{ userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2027, days: 25 }]);
      const updated = await w.store.setCarriedOverDays(row!.id, 4.5);
      assert.deepEqual([updated.id, updated.carriedOverDays, updated.days], [row!.id, 4.5, 25]);
    });

    test("an override sets days and adjustment, creates a row with nothing carried, and keeps carried-over days", async () => {
      const w = await make();
      const created = await w.store.writeOverride({ userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2026, days: 30, adjustmentDays: -1 });
      assert.deepEqual([created.days, created.adjustmentDays, created.carriedOverDays], [30, -1, 0]);
      await w.store.setCarriedOverDays(created.id, 2);
      const changed = await w.store.writeOverride({ userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2026, days: 28, adjustmentDays: 0 });
      assert.deepEqual([changed.id, changed.days, changed.adjustmentDays, changed.carriedOverDays], [created.id, 28, 0, 2]);
    });

    test("a list returns the asked years plus the latest earlier row of each type, and filters people and types", async () => {
      const w = await make();
      await w.store.insertMissing([
        { userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2024, days: 20 },
        { userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2025, days: 22 },
        { userId: w.userId, leaveTypeId: w.leaveTypeId, year: 2026, days: 25 },
        { userId: w.userId, leaveTypeId: w.otherLeaveTypeId, year: 2026, days: 5 },
        { userId: w.otherUserId, leaveTypeId: w.leaveTypeId, year: 2026, days: 10 },
      ]);
      const key = (r: { userId: string; leaveTypeId: string; year: number }) => `${r.userId === w.userId ? "me" : "other"}/${r.leaveTypeId === w.leaveTypeId ? "A" : "B"}/${r.year}`;
      const mine = (await w.store.list({ userIds: [w.userId], years: [2026] })).map(key).sort();
      assert.deepEqual(mine, ["me/A/2025", "me/A/2026", "me/B/2026"], "2025 is the latest earlier row of type A; 2024 is not returned");
      const onlyA = (await w.store.list({ userIds: [w.userId], years: [2026], leaveTypeIds: [w.leaveTypeId] })).map(key).sort();
      assert.deepEqual(onlyA, ["me/A/2025", "me/A/2026"]);
      assert.deepEqual(await w.store.list({ userIds: [], years: [2026] }), []);
      assert.deepEqual(await w.store.list({ userIds: [w.userId], years: [2026], leaveTypeIds: [] }), []);
    });
  });
}
