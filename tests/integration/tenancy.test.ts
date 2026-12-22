import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { findDepartment, findLeaveType, listAllLeaveTypes, listDepartments } from "@/modules/organisation/read-model";
import { findLevel, listLevels } from "@/modules/organisation/read-model";
import { findRequestForReview, findRequestOfUser } from "@/modules/leave/read-model";
import { findAllowanceRule } from "@/modules/balances/read-model";
import { findPerson } from "@/modules/people/read-model";
import { getTeamMember } from "@/modules/people";
import { isDomainError } from "@/domain/errors";
import { seedCompany } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";
import * as schema from "@/db/schema";
import { firstRow } from "../support/rows";

describe("tenant isolation: company B's id never reaches company A's rows", { skip }, () => {
  let t: TestDatabase;
  before(async () => {
    t = await createTestDatabase();
  });
  after(async () => {
    await t?.drop();
  });

  test("repository finders and lists scope to the company they are given", async () => {
    const a = await seedCompany(t.db, { ann: { role: "admin" }, amy: {} });
    const b = await seedCompany(t.db, { bob: { role: "admin" } });
    const dept = firstRow(await t.db.insert(schema.departments).values({ companyId: a.companyId, name: "Ops" }).returning());
    const level = firstRow(await t.db.insert(schema.levels).values({ companyId: a.companyId, name: "Senior" }).returning());
    const request = firstRow(await t.db
      .insert(schema.leaveRequests)
      .values({ companyId: a.companyId, userId: a.people.amy.id, leaveTypeId: a.pto, startDate: "2026-11-02", endDate: "2026-11-02", dayPortion: "full", days: 1, status: "pending" })
      .returning());

    assert.equal(await findDepartment(t.db, b.companyId, dept.id), undefined);
    assert.equal(await findLevel(t.db, b.companyId, level.id), undefined);
    assert.equal(await findLeaveType(t.db, b.companyId, a.pto), undefined);
    assert.equal(await findPerson(t.db, b.companyId, a.people.amy.id), undefined);
    assert.equal(await findRequestOfUser(t.db, b.companyId, a.people.amy.id, request.id), undefined);
    assert.equal(await findRequestForReview(t.db, b.companyId, request.id), undefined);
    assert.equal(await findAllowanceRule(t.db, b.companyId, dept.id), undefined);

    assert.deepEqual((await listDepartments(t.db, b.companyId)).map((d) => d.id), []);
    assert.deepEqual((await listLevels(t.db, b.companyId)).map((l) => l.id), []);
    assert.ok((await listAllLeaveTypes(t.db, b.companyId)).every((lt) => lt.id !== a.pto && lt.id !== a.archived));
    // The same calls with the owning company still work: the checks above are not vacuous.
    assert.equal((await findDepartment(t.db, a.companyId, dept.id))?.id, dept.id);
    assert.equal((await findPerson(t.db, a.companyId, a.people.amy.id))?.id, a.people.amy.id);
  });

  test("a use case given another company's person id answers not_found", async () => {
    const a = await seedCompany(t.db, { ann: { role: "admin" } });
    const b = await seedCompany(t.db, { bob: {}, bea: {} });
    const ctx = createTestContext(t.db);
    await assert.rejects(
      () => getTeamMember(ctx, a.people.ann, b.people.bob.id),
      (err) => isDomainError(err, "not_found"),
    );
  });
});
