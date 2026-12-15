/**
 * Makes the database the e2e server runs on: a fresh embedded one, migrated, with two
 * companies (the second only to prove that one company's ids are 404 to the other).
 * Writes who is who to `E2E_FIXTURE`. Runs before `next start`, because embedded mode
 * lets one process hold the data directory.
 */
import { rmSync, writeFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { openDatabase } from "../../src/db/connect";
import { migrateDatabase } from "../../src/db/connect";
import * as schema from "../../src/db/schema";
import { seedCompany } from "../integration/fixtures";

const dataDir = process.env.OOOHM_DATA_DIR!;
const fixturePath = process.env.E2E_FIXTURE!;
rmSync(dataDir, { recursive: true, force: true });
const config = { kind: "embedded", dataDir } as const;
const handle = await openDatabase(config, { purpose: "e2e prepare", max: 1 });
try {
  await migrateDatabase(config, { embedded: handle });
  const { db } = handle;
  const acme = await seedCompany(db, { ada: { role: "admin" }, mia: { role: "manager" }, eli: { managerKey: "mia" } });
  await db.update(schema.leaveTypes).set({ defaultAllowanceDays: 25 }).where(eq(schema.leaveTypes.companyId, acme.companyId));
  await db.update(schema.companies).set({ name: "Acme" }).where(eq(schema.companies.id, acme.companyId));
  const other = await seedCompany(db, { olga: { role: "admin" }, oscar: {} });
  await db.update(schema.leaveTypes).set({ defaultAllowanceDays: 25 }).where(eq(schema.leaveTypes.companyId, other.companyId));
  const [request] = await db
    .insert(schema.leaveRequests)
    .values({ companyId: other.companyId, userId: other.people.oscar!.id, leaveTypeId: other.pto, startDate: "2027-03-01", endDate: "2027-03-01", dayPortion: "full", days: 1, status: "pending" })
    .returning();
  writeFileSync(
    fixturePath,
    JSON.stringify({
      admin: acme.people.ada!.email,
      manager: acme.people.mia!.email,
      employee: acme.people.eli!.email,
      otherCompanyRequestId: request!.id,
      otherCompanyPersonId: other.people.oscar!.id,
    }),
  );
} finally {
  await handle.close();
}
