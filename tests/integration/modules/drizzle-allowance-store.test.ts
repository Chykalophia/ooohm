import { after, before } from "node:test";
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
    const c = await seedCompany(t.db, { ann: {}, amy: {} });
    const other = await addLeaveType(t.db, c.companyId, { code: "SICK" });
    return { store: createDrizzleAllowanceStore(t.db), userId: c.people.ann!.id, otherUserId: c.people.amy!.id, leaveTypeId: c.pto, otherLeaveTypeId: other };
  },
  { skip },
);
