import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { deactivatePerson, deletePerson, importPeople } from "@/modules/people";
import { createSequenceIdGenerator } from "@/shared/kernel/id-generator";
import { companyAudit, companyEvents, seedCompany } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";

/**
 * ADR-0003: the people module's commands return a `ServiceResult`. An expected failure comes
 * back as `err` (not a throw), after the transaction has rolled back, even when it happens
 * after the use case has written.
 */
describe("people use cases return results", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  test("an import that fails after writing is an err value and leaves no person, department, audit row or event", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" } });
    // The second new person gets an id that is already taken, so their insert fails after
    // the department and the first person were written: the unique violation is refused
    // as already_exists, and everything before it rolls back.
    const ctx = createTestContext(t.db, { ids: createSequenceIdGenerator([randomUUID(), co.people.boss.id]) });
    const csv = ["email,name,role,department", "one@example.com,One,employee,Design", "two@example.com,Two,employee,Design"].join("\n");

    const result = await importPeople(ctx, co.people.boss, { csv, sendInvites: true });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "already_exists");
    const people = await t.db.select().from(schema.user).where(eq(schema.user.companyId, co.companyId));
    assert.deepEqual(people.map((p) => p.email), [co.people.boss.email]);
    assert.deepEqual(await t.db.select().from(schema.departments).where(eq(schema.departments.companyId, co.companyId)), []);
    assert.deepEqual(await companyAudit(t.db, co.companyId), []);
    assert.deepEqual(await companyEvents(t.db, co.companyId), []);
    assert.equal(ctx.deferred(), 0, "no invite email after a rollback");
  });

  test("a refused delete is an err value carrying what blocks it", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" }, ana: {} });
    const ctx = createTestContext(t.db);

    const result = await deletePerson(ctx, co.people.boss, co.people.ana.id, { mode: "scrubbed", confirmName: co.people.ana.name });

    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, "deletion_blocked");
    assert.ok(result.error.details && "stillActive" in result.error.details && result.error.details.stillActive);
    assert.deepEqual(await companyAudit(t.db, co.companyId), []);
  });

  test("a refusal before the transaction opens is an err value too", async () => {
    const co = await seedCompany(t.db, { boss: { role: "admin" } });
    const result = await deactivatePerson(createTestContext(t.db), co.people.boss, co.people.boss.id);
    assert.deepEqual(result.ok ? null : result.error.code, "self_change_not_allowed");
  });
});
