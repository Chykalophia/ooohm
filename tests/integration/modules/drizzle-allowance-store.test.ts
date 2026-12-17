import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { createDrizzleAllowanceStore } from "@/modules/balances/infrastructure/drizzle-allowance-store";
import { addLeaveType, seedCompany } from "../fixtures";
import { createTestDatabase, skip, type TestDatabase } from "../harness";
import { allowanceStoreContract } from "../../support/allowance-store.contract";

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
    return {
      store: {
        ...createDrizzleAllowanceStore(t.db),
        // A lock needs a transaction (the rollover always runs in one); here each call gets its own.
        lockMember: (companyId: string, userId: string) => t.db.transaction((tx) => createDrizzleAllowanceStore(tx).lockMember(companyId, userId)),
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
