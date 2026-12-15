import { eq } from "drizzle-orm";
import { after, before } from "node:test";
import * as schema from "@/db/schema";
import { createDrizzleApprovalContextReader } from "@/modules/approvals";
import type { RoutingRequester } from "@/modules/leave/ports";
import type { ApprovalWorld } from "../../../support/approval-world";
import { approvalContextReaderContract } from "../../../support/approval-context-reader.contract";
import { seedCompany } from "../../fixtures";
import { createTestDatabase, skip, type TestDatabase } from "../../harness";

let t: TestDatabase;
before(async () => {
  if (!skip) t = await createTestDatabase();
});
after(async () => {
  await t?.drop();
});

approvalContextReaderContract(
  "Drizzle",
  async (scenario): Promise<ApprovalWorld> => {
    // People are created in list order a second apart, so earlier means longer-standing.
    const specs = Object.fromEntries(
      scenario.people.map((p, i) => [
        p.key,
        {
          role: p.role ?? "employee",
          isActive: p.active ?? true,
          canSelfApprove: p.canSelfApprove ?? false,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
          ...(p.managerKey ? { managerKey: p.managerKey } : {}),
        },
      ]),
    );
    const company = await seedCompany(t.db, specs);
    const departmentIds = new Map<string, string>();
    for (const d of scenario.departments ?? []) {
      const [row] = await t.db
        .insert(schema.departments)
        .values({ companyId: company.companyId, name: d.key, managerId: d.managerKey ? company.people[d.managerKey]!.id : null })
        .returning();
      departmentIds.set(d.key, row!.id);
    }
    for (const p of scenario.people) {
      if (p.departmentKey) await t.db.update(schema.user).set({ departmentId: departmentIds.get(p.departmentKey)! }).where(eq(schema.user.id, company.people[p.key]!.id));
    }
    const idOf = (key: string) => company.people[key]!.id;
    return {
      idOf,
      requester(key): RoutingRequester {
        const p = scenario.people.find((x) => x.key === key)!;
        return {
          id: idOf(key),
          role: p.role ?? "employee",
          canSelfApprove: p.canSelfApprove ?? false,
          managerId: p.managerKey ? idOf(p.managerKey) : null,
          departmentId: p.departmentKey ? (departmentIds.get(p.departmentKey) ?? null) : null,
        };
      },
      reader: createDrizzleApprovalContextReader(t.db, company.companyId),
    };
  },
  { skip },
);
