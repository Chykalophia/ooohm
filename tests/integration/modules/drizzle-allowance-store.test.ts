import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createDrizzleAllowanceStore } from "@/modules/balances/infrastructure/drizzle-allowance-store";
import type { AllowanceStore } from "@/modules/balances/ports";
import { addLeaveType, seedCompany } from "../fixtures";
import { createTestDatabase, skip, type TestDatabase } from "../harness";
import { allowanceStoreContract } from "../../support/allowance-store.contract";
import { firstRow } from "../../support/rows";

let t: TestDatabase;
before(async () => {
  if (!skip) t = await createTestDatabase();
});
after(async () => {
  await t?.drop();
});

allowanceStoreContract(
  "Drizzle",
  async () => {
    const c = await seedCompany(t.db, { ann: {}, amy: {}, ivy: { isActive: false } });
    const other = await addLeaveType(t.db, c.companyId, { code: "SICK" });
    // Writes and locks need a transaction (the rollover always runs in one); here each call gets its own.
    const inTransaction = <A extends unknown[], R>(call: (store: AllowanceStore) => (...args: A) => Promise<R>) =>
      (...args: A) => t.db.transaction((tx) => call(createDrizzleAllowanceStore(tx))(...args));
    return {
      store: {
        ...createDrizzleAllowanceStore(t.db),
        insertMissing: inTransaction((store) => store.insertMissing),
        setCarriedOverDays: inTransaction((store) => store.setCarriedOverDays),
        writeOverride: inTransaction((store) => store.writeOverride),
        lockMember: inTransaction((store) => store.lockMember),
      },
      companyId: c.companyId,
      userId: c.people.ann!.id,
      otherUserId: c.people.amy!.id,
      inactiveUserId: c.people.ivy!.id,
      leaveTypeId: c.pto,
      otherLeaveTypeId: other,
      async ruleFor(userId, leaveTypeId, days) {
        const [department] = await t.db.insert(schema.departments).values({ companyId: c.companyId, name: `Team of ${userId}` }).returning();
        await t.db.update(schema.user).set({ departmentId: department!.id }).where(eq(schema.user.id, userId));
        await t.db.insert(schema.allowanceRules).values({ companyId: c.companyId, leaveTypeId, departmentId: department!.id, days });
      },
      async book({ userId, leaveTypeId, status, split }) {
        const years = split.map((y) => y.year);
        const [request] = await t.db
          .insert(schema.leaveRequests)
          .values({
            companyId: c.companyId,
            userId,
            leaveTypeId,
            // The dates only need to cover the split's years; the split is what is summed.
            startDate: `${Math.min(...years)}-12-30`,
            endDate: Math.max(...years) > Math.min(...years) ? `${Math.max(...years)}-01-02` : `${Math.min(...years)}-12-31`,
            days: split.reduce((sum, y) => sum + y.days, 0),
            status,
          })
          .returning();
        await t.db.insert(schema.leaveRequestDays).values(split.map((y) => ({ requestId: request!.id, ...y })));
      },
    };
  },
  { skip },
);

test("a store on the pool refuses to lock a member: the lock would be released at once", { skip }, async () => {
  const c = await seedCompany(t.db, { ann: {} });
  await assert.rejects(createDrizzleAllowanceStore(t.db).lockMember(c.companyId, c.people.ann!.id), /needs a store built on a transaction/);
});

test("a store on the pool refuses to write: an allowance change commits with its audit row or not at all", { skip }, async () => {
  const c = await seedCompany(t.db, { ann: {} });
  const store = createDrizzleAllowanceStore(t.db);
  const where = { userId: c.people.ann.id, leaveTypeId: c.pto, year: 2026 };
  await assert.rejects(store.insertMissing([{ ...where, days: 20 }]), /needs a store built on a transaction/);
  await assert.rejects(store.writeOverride({ ...where, days: 20, adjustmentDays: 0 }), /needs a store built on a transaction/);
  const row = firstRow(await t.db.insert(schema.allowances).values({ ...where, days: 20 }).returning());
  await assert.rejects(store.setCarriedOverDays(row.id, 2), /needs a store built on a transaction/);
  assert.equal(firstRow(await t.db.select().from(schema.allowances).where(eq(schema.allowances.id, row.id))).carriedOverDays, 0, "nothing was written");
});
