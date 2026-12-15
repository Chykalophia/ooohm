import { after, before } from "node:test";
import { createDrizzleLeaveRequestRepository } from "@/modules/leave/infrastructure/drizzle-leave-request-store";
import { seedCompany } from "../../fixtures";
import { createTestDatabase, skip, type TestDatabase } from "../../harness";
import { leaveRequestRepositoryContract } from "../../../support/leave-request-repository.contract";

let t: TestDatabase;
before(async () => {
  if (!skip) t = await createTestDatabase();
});
after(async () => {
  await t?.drop();
});

leaveRequestRepositoryContract(
  "Drizzle",
  async () => {
    const a = await seedCompany(t.db, { ann: {}, amy: {}, mia: { role: "manager" }, max: { role: "manager" } });
    const b = await seedCompany(t.db, { bob: {} });
    return {
      repo: createDrizzleLeaveRequestRepository(t.db),
      companyId: a.companyId,
      otherCompanyId: b.companyId,
      userId: a.people.ann!.id,
      otherUserId: a.people.amy!.id,
      approverId: a.people.mia!.id,
      otherApproverId: a.people.max!.id,
      leaveTypeId: a.pto,
    };
  },
  { skip },
);
