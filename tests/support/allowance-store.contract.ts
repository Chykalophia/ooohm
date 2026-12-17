import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { AllowanceStore } from "@/modules/balances/ports";
import type { YearDays } from "@/modules/leave/domain";

export interface AllowanceWorld {
  store: AllowanceStore;
  companyId: string;
  userId: string;
  otherUserId: string;
  /** A member of the company who is deactivated. */
  inactiveUserId: string;
  leaveTypeId: string;
  otherLeaveTypeId: string;
  /** Places `userId` where a new allowance rule gives them `days` of `leaveTypeId` by default. */
  ruleFor(userId: string, leaveTypeId: string, days: number): Promise<void>;
  /** Stores a request of the person with its per-year split. */
  book(booking: { userId: string; leaveTypeId: string; status: "pending" | "approved" | "rejected" | "cancelled"; split: YearDays[] }): Promise<void>;
}

/** An id no one has, in the shape the database expects. */
const NOBODY = "00000000-0000-4000-8000-00000000abcd";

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

    test("locking a member reads them and whether they are active; a stranger or another company's member reads as nothing", async () => {
      const w = await make();
      assert.deepEqual(await w.store.lockMember(w.companyId, w.userId), { id: w.userId, isActive: true });
      assert.deepEqual(await w.store.lockMember(w.companyId, w.inactiveUserId), { id: w.inactiveUserId, isActive: false });
      assert.equal(await w.store.lockMember(w.companyId, NOBODY), undefined);
      assert.equal(await w.store.lockMember(NOBODY, w.userId), undefined);
    });

    test("defaults are each type's own until a rule places someone: then theirs, for that type only", async () => {
      const w = await make();
      const a = { id: w.leaveTypeId, defaultAllowanceDays: 25 };
      const b = { id: w.otherLeaveTypeId, defaultAllowanceDays: null };
      const before = await w.store.allowanceDefaults(w.companyId, [w.userId, w.otherUserId]);
      assert.deepEqual([before(w.userId, a), before(w.userId, b)], [25, null]);
      await w.ruleFor(w.userId, w.leaveTypeId, 30);
      const after = await w.store.allowanceDefaults(w.companyId, [w.userId, w.otherUserId]);
      assert.deepEqual([after(w.userId, a), after(w.otherUserId, a), after(w.userId, b)], [30, 25, null]);
    });

    test("booked days sum approved and pending apart, per year, leave out rejected and cancelled, and filter people, years and types", async () => {
      const w = await make();
      await w.book({ userId: w.userId, leaveTypeId: w.leaveTypeId, status: "approved", split: [{ year: 2026, days: 2 }, { year: 2027, days: 1 }] });
      await w.book({ userId: w.userId, leaveTypeId: w.leaveTypeId, status: "pending", split: [{ year: 2026, days: 1 }] });
      await w.book({ userId: w.userId, leaveTypeId: w.leaveTypeId, status: "cancelled", split: [{ year: 2026, days: 5 }] });
      await w.book({ userId: w.userId, leaveTypeId: w.leaveTypeId, status: "rejected", split: [{ year: 2026, days: 5 }] });
      await w.book({ userId: w.userId, leaveTypeId: w.otherLeaveTypeId, status: "approved", split: [{ year: 2026, days: 3 }] });
      await w.book({ userId: w.otherUserId, leaveTypeId: w.leaveTypeId, status: "approved", split: [{ year: 2026, days: 4 }] });
      const key = (r: { leaveTypeId: string; year: number; approved: number; pending: number }) =>
        `${r.leaveTypeId === w.leaveTypeId ? "A" : "B"}/${r.year}: ${r.approved} + ${r.pending}`;
      assert.deepEqual((await w.store.bookedDays({ userIds: [w.userId], years: [2026] })).map(key).sort(), ["A/2026: 2 + 1", "B/2026: 3 + 0"]);
      const onlyA = await w.store.bookedDays({ userIds: [w.userId], years: [2026, 2027], leaveTypeIds: [w.leaveTypeId] });
      assert.deepEqual(onlyA.map(key).sort(), ["A/2026: 2 + 1", "A/2027: 1 + 0"]);
      assert.ok(onlyA.every((r) => r.userId === w.userId));
      assert.deepEqual(await w.store.bookedDays({ userIds: [], years: [2026] }), []);
      assert.deepEqual(await w.store.bookedDays({ userIds: [w.userId], years: [] }), []);
      assert.deepEqual(await w.store.bookedDays({ userIds: [w.userId], years: [2026], leaveTypeIds: [] }), []);
    });
  });
}
