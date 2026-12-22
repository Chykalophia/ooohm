import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/db/schema";
import { DomainError } from "@/domain/errors";
import { createDepartment } from "@/modules/organisation";
import { addHoliday } from "@/modules/holidays";
import { commitThenNotify, saveEmailCopy } from "@/modules/notifications";
import { attempt } from "@/shared/lib/result";
import { companyAudit, companyEvents, seedCompany } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";

/**
 * ADR-0003 for the organisation, holidays and notifications modules: the admin commands
 * return a `ServiceResult`. A failure after the unit of work has written comes back as
 * `err` (not a throw), and only once the transaction has rolled back, so nothing it wrote
 * is left behind.
 */
describe("admin use cases return results", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  test("organisation: a department create that writes, then fails, is an err value and leaves no department, audit row or event", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" } });
    const ctx = createTestContext(t.db);
    // Stands in for a concurrent create racing past the name check: the database refuses the
    // name only after this one's row is written, as the unique index would.
    await t.db.execute(
      sql.raw(`create function test_department_race() returns trigger language plpgsql as $$
        begin
          raise exception 'duplicate department name' using errcode = '23505', constraint = 'departments_company_lower_name_uq';
        end $$`),
    );
    await t.db.execute(sql.raw("create trigger test_department_race after insert on departments for each row execute function test_department_race()"));
    try {
      const result = await createDepartment(ctx, co.people.boss, "Ops");
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.error.code, "already_exists");
    } finally {
      await t.db.execute(sql.raw("drop trigger test_department_race on departments"));
      await t.db.execute(sql.raw("drop function test_department_race()"));
    }
    assert.deepEqual(await t.db.select().from(schema.departments).where(eq(schema.departments.companyId, co.companyId)), []);
    assert.deepEqual(await companyAudit(t.db, co.companyId, "department."), []);
    assert.deepEqual(await companyEvents(t.db, co.companyId, "department."), []);

    const created = await createDepartment(ctx, co.people.boss, "Ops");
    assert.equal(created.ok ? created.value.name : created.error.code, "Ops", "with the race gone, the same create succeeds");
  });

  test("holidays: a holiday that is written, then fails its recount, is an err value and leaves no holiday, audit row or event", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" } });
    const ctx = createTestContext(t.db);
    // A misconfigured deployment: the recount after the insert cannot resolve the policy.
    await t.db.update(schema.companies).set({ allowancePolicy: "retired_policy" }).where(eq(schema.companies.id, co.companyId));
    const holidays = () => t.db.select().from(schema.holidays).where(eq(schema.holidays.companyId, co.companyId));
    const seeded = await holidays();

    const result = await addHoliday(ctx, co.people.boss, { date: "2026-12-24", name: "Christmas Eve" });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "policy_unavailable");
    assert.deepEqual(await holidays(), seeded, "the company's holidays are as they were");
    assert.deepEqual(await companyAudit(t.db, co.companyId, "holiday."), []);
    assert.deepEqual(await companyEvents(t.db, co.companyId, "holiday."), []);
  });

  test("notifications: a refused save is an err value naming the field, and a unit of work that writes, then fails, leaves no row and sends nothing", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" } });
    const ctx = createTestContext(t.db);
    const templates = () => t.db.select().from(schema.emailTemplates).where(eq(schema.emailTemplates.companyId, co.companyId));

    const refused = await saveEmailCopy(ctx, co.people.boss, "leave.requested", { subject: "Hi {{nobody}}", message: "" });
    assert.equal(refused.ok, false);
    if (refused.ok) return;
    assert.equal(refused.error.code, "invalid_input");
    assert.deepEqual(refused.error.details, { field: "subject" });
    assert.deepEqual(await templates(), []);

    // The module's unit of work, as every migrated use case runs it: the refusal is thrown
    // inside, and becomes a value only after the rollback.
    const failed = await attempt(() =>
      commitThenNotify(ctx, co.companyId, async (tx) => {
        await tx.insert(schema.emailTemplates).values({ companyId: co.companyId, type: "leave.requested", subject: "Written" });
        throw new DomainError("conflict");
      }),
    );
    assert.equal(failed.ok, false);
    if (failed.ok) return;
    assert.equal(failed.error.code, "conflict");
    assert.deepEqual(await templates(), []);
    await ctx.settle();
    assert.deepEqual(ctx.sent, []);
  });
});
