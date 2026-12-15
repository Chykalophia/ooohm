import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { executeRows } from "@/db/rows";
import * as schema from "@/db/schema";
import type { Transaction } from "@/db/types";
import { ANY_COMPANY, inTransaction } from "@/modules/notifications";
import { seedCompany, setAllowance, type Company } from "./fixtures";
import { createTestContext, createTestDatabase, skip, type TestDatabase } from "./harness";

/** The tables migration 0031 protects (the same list as `scripts/rls.mts`). */
const PROTECTED = ["leave_requests", "leave_request_days", "allowances", "audit_log", "api_keys", "webhook_endpoints"];

describe("row-level security: a transaction that names a company sees only its rows (ADR-0004)", { skip }, () => {
  let t: TestDatabase;
  let a: Company;
  let b: Company;
  const probe = `rls_probe_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const requestOf: Record<"a" | "b", string> = { a: "", b: "" };

  before(async () => {
    t = await createTestDatabase();
    a = await seedCompany(t.db, { ann: { role: "admin" }, amy: {} });
    b = await seedCompany(t.db, { bob: { role: "admin" }, bea: {} });
    for (const [key, c, person] of [["a", a, a.people.amy], ["b", b, b.people.bea]] as const) {
      const [r] = await t.db
        .insert(schema.leaveRequests)
        .values({ companyId: c.companyId, userId: person.id, leaveTypeId: c.pto, startDate: "2026-11-02", endDate: "2026-11-02", dayPortion: "full", days: 1, status: "pending" })
        .returning();
      requestOf[key] = r.id;
      await t.db.insert(schema.leaveRequestDays).values({ requestId: r.id, year: 2026, days: 1 });
      await setAllowance(t.db, { userId: person.id, leaveTypeId: c.pto, year: 2026, days: 20 });
      await t.db.insert(schema.apiKeys).values({ companyId: c.companyId, name: "k", prefix: randomUUID().slice(0, 8), keyHash: randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""), scopes: ["read"], createdBy: c.people[key === "a" ? "ann" : "bob"]!.id });
    }
    await t.db.insert(schema.auditLog).values({ companyId: null, actorKind: "system", actorProcess: "test", entityType: "system", entityId: "x", action: "noop" });
    await t.db.execute(sql.raw(`CREATE ROLE ${probe}`));
    await t.db.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${probe}`));
    await t.db.execute(sql.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${probe}`));
    for (const table of PROTECTED) await t.db.execute(sql.raw(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
  });

  after(async () => {
    if (!t) return;
    for (const table of PROTECTED) await t.db.execute(sql.raw(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`));
    await t.db.execute(sql.raw(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${probe}`));
    await t.db.execute(sql.raw(`REVOKE USAGE ON SCHEMA public FROM ${probe}`));
    await t.db.execute(sql.raw(`DROP ROLE ${probe}`));
    await t.drop();
  });

  /** Runs `work` as the restricted probe role, with `app.company_id` set to `company` (or left unset). */
  async function asProbe<T>(company: string | null, work: (tx: Transaction) => Promise<T>): Promise<T> {
    return t.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${probe}`));
      if (company !== null) await tx.execute(sql`select set_config('app.company_id', ${company}, true)`);
      return work(tx);
    });
  }
  const ids = async (tx: Transaction, table: string, column: string) =>
    (await executeRows<Record<string, string>>(tx, sql.raw(`select ${column} as id from ${table}`))).map((r) => r.id);

  test("a named company sees its own rows and none of the other's, on every protected table", async () => {
    await asProbe(a.companyId, async (tx) => {
      assert.deepEqual(await ids(tx, "leave_requests", "id"), [requestOf.a]);
      assert.deepEqual(await ids(tx, "leave_request_days", "request_id"), [requestOf.a]);
      assert.deepEqual(await ids(tx, "allowances", "user_id"), [a.people.amy.id]);
      assert.equal((await ids(tx, "api_keys", "company_id")).every((c) => c === a.companyId), true);
      assert.equal((await ids(tx, "audit_log", "coalesce(company_id::text, 'none')")).some((c) => c === b.companyId), false);
      assert.equal((await ids(tx, "webhook_endpoints", "company_id")).some((c) => c === b.companyId), false);
    });
  });

  test("another company's rows cannot be changed or removed, and a row for another company cannot be written", async () => {
    await asProbe(a.companyId, async (tx) => {
      const upd = await executeRows(tx, sql`update leave_requests set note = 'x' where id = ${requestOf.b} returning id`);
      assert.equal(upd.length, 0);
      const del = await executeRows(tx, sql`delete from leave_requests where id = ${requestOf.b} returning id`);
      assert.equal(del.length, 0);
    });
    await assert.rejects(
      () =>
        asProbe(a.companyId, (tx) =>
          tx.insert(schema.leaveRequests).values({ companyId: b.companyId, userId: b.people.bea.id, leaveTypeId: b.pto, startDate: "2026-12-01", endDate: "2026-12-01", dayPortion: "full", days: 1, status: "pending" }),
        ),
      (err) => /row-level security/.test(String((err as { cause?: unknown }).cause ?? err)),
    );
  });

  test("a transaction that names no company sees every company (cross-company work keeps working)", async () => {
    await asProbe(null, async (tx) => {
      assert.deepEqual((await ids(tx, "leave_requests", "id")).sort(), [requestOf.a, requestOf.b].sort());
    });
  });

  test("inTransaction records its company, and ANY_COMPANY leaves it unset", async () => {
    const ctx = createTestContext(t.db);
    const read = (tx: Transaction) => executeRows<{ v: string | null }>(tx, sql`select current_setting('app.company_id', true) as v`).then((r) => r[0]?.v ?? null);
    assert.equal(await inTransaction(ctx, a.companyId, read), a.companyId);
    assert.ok(["", null].includes(await inTransaction(ctx, ANY_COMPANY, read)));
    assert.ok(["", null].includes(await t.db.transaction(read)), "the setting does not outlive the transaction");
  });
});
