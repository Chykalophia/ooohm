import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { RLS_TABLES } from "@/db/tenant-scope";
import { isDatabaseReachable, isTenantScopeMissing } from "@/modules/jobs";
import { createTestDatabase, skip, type TestDatabase } from "./harness";

/**
 * The health check fails when row-level security is on in the database but the app does not
 * name a company on its reads: its pages would come back empty while it looked healthy.
 * `pnpm db:rls on` relies on that answer to switch itself back off.
 */
describe("health", { skip }, () => {
  let t: TestDatabase;
  const setRls = async (on: boolean) => {
    for (const table of RLS_TABLES) await t.db.execute(sql.raw(`alter table ${table} ${on ? "enable" : "disable"} row level security`));
  };

  before(async () => {
    t = await createTestDatabase();
    await setRls(false);
  });
  after(async () => {
    await t?.drop();
  });

  test("a reachable database with row-level security off is healthy, scoped or not", async () => {
    assert.equal(await isDatabaseReachable({ db: t.db }), true);
    assert.equal(await isTenantScopeMissing({ db: t.db, tenantIsolation: false }), false);
    assert.equal(await isTenantScopeMissing({ db: t.db, tenantIsolation: true }), false);
  });

  test("row-level security on while the app reads unscoped is reported; with DATABASE_RLS=on it is not", async () => {
    await t.db.execute(sql.raw("alter table leave_requests enable row level security"));
    try {
      assert.equal(await isTenantScopeMissing({ db: t.db, tenantIsolation: false }), true);
      assert.equal(await isTenantScopeMissing({ db: t.db, tenantIsolation: true }), false);
    } finally {
      await setRls(false);
    }
  });
});
