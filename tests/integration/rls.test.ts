import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { executeRows } from "@/db/rows";
import * as schema from "@/db/schema";
import type { Transaction } from "@/db/types";
import { resolveDatabaseConfig } from "@/db/config";
import { migrateDatabase } from "@/db/connect";
import { CROSS_COMPANY, crossCompany, scopeTransaction } from "@/db/tenant-scope";
import { inTransaction } from "@/modules/notifications";
import { seedCompany, setAllowance, type Company } from "./fixtures";
import { createTestContext, createTestDatabase, needsServer, RLS_TABLES, skip, type TestDatabase } from "./harness";
import { firstRow } from "../support/rows";

const PROTECTED = RLS_TABLES;

describe("row-level security is fail-closed: a transaction sees only the company it names, or nothing (ADR-0004)", { skip }, () => {
  let t: TestDatabase;
  let a: Company<"ann" | "amy">;
  let b: Company<"bob" | "bea">;
  const probe = `rls_probe_${randomUUID().replaceAll("-", "").slice(0, 10)}`;
  const requestOf: Record<"a" | "b", string> = { a: "", b: "" };

  before(async () => {
    t = await createTestDatabase();
    a = await seedCompany(t.db, { ann: { role: "admin" }, amy: {} });
    b = await seedCompany(t.db, { bob: { role: "admin" }, bea: {} });
    for (const [key, c, person, admin] of [["a", a, a.people.amy, a.people.ann], ["b", b, b.people.bea, b.people.bob]] as const) {
      const r = firstRow(await t.db
        .insert(schema.leaveRequests)
        .values({ companyId: c.companyId, userId: person.id, leaveTypeId: c.pto, startDate: "2026-11-02", endDate: "2026-11-02", dayPortion: "full", days: 1, status: "pending" })
        .returning());
      requestOf[key] = r.id;
      await t.db.insert(schema.leaveRequestDays).values({ requestId: r.id, year: 2026, days: 1 });
      await setAllowance(t.db, { userId: person.id, leaveTypeId: c.pto, year: 2026, days: 20 });
      await t.db.insert(schema.apiKeys).values({ companyId: c.companyId, name: "k", prefix: randomUUID().slice(0, 8), keyHash: randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", ""), scopes: ["read"], createdBy: admin.id });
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

  /**
   * Runs `work` as the restricted probe role, with `app.company_id` set to `company` (or left
   * unset), and `app.cross_company` set to `reason` when given.
   */
  async function asProbe<T>(company: string | null, work: (tx: Transaction) => Promise<T>, reason?: string): Promise<T> {
    return t.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${probe}`));
      if (company !== null) await tx.execute(sql`select set_config('app.company_id', ${company}, true)`);
      if (reason !== undefined) await tx.execute(sql`select set_config('app.cross_company', ${reason}, true)`);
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

  test("a transaction that names no company sees nothing, on every protected table, and cannot write", async () => {
    await asProbe(null, async (tx) => {
      assert.deepEqual(await ids(tx, "leave_requests", "id"), []);
      assert.deepEqual(await ids(tx, "leave_request_days", "request_id"), []);
      assert.deepEqual(await ids(tx, "allowances", "user_id"), []);
      assert.deepEqual(await ids(tx, "api_keys", "company_id"), []);
      assert.deepEqual(await ids(tx, "webhook_endpoints", "company_id"), []);
      assert.equal((await ids(tx, "audit_log", "coalesce(company_id::text, 'none')")).some((c) => c !== "none"), false);
      const upd = await executeRows(tx, sql`update leave_requests set note = 'x' where id = ${requestOf.a} returning id`);
      assert.equal(upd.length, 0);
    });
    await assert.rejects(
      () =>
        asProbe(null, (tx) =>
          tx.insert(schema.leaveRequests).values({ companyId: a.companyId, userId: a.people.amy.id, leaveTypeId: a.pto, startDate: "2026-12-02", endDate: "2026-12-02", dayPortion: "full", days: 1, status: "pending" }),
        ),
      (err) => /row-level security/.test(String((err as { cause?: unknown }).cause ?? err)),
    );
  });

  test("a named company cannot write an audit row with no company, nor move its own row there", async () => {
    const [own] = await t.db
      .insert(schema.auditLog)
      .values({ companyId: a.companyId, actorKind: "system", actorProcess: "test", entityType: "system", entityId: "y", action: "noop" })
      .returning();
    const refused = (err: unknown) => /row-level security/.test(String((err as { cause?: unknown }).cause ?? err));
    await assert.rejects(
      () => asProbe(a.companyId, (tx) => tx.insert(schema.auditLog).values({ companyId: null, actorKind: "system", actorProcess: "test", entityType: "system", entityId: "z", action: "noop" })),
      refused,
    );
    await assert.rejects(() => asProbe(a.companyId, (tx) => tx.execute(sql`update audit_log set company_id = null where id = ${own!.id}`)), refused);
  });

  test("a company id in capitals names the same company (Postgres prints uuids in lowercase)", async () => {
    await t.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL ROLE ${probe}`));
      await scopeTransaction(tx, a.companyId.toUpperCase());
      assert.deepEqual(await ids(tx, "leave_requests", "id"), [requestOf.a]);
    });
  });

  test("a malformed company setting fails closed: no rows, no error", async () => {
    for (const setting of ["", " ", "not-a-uuid", `${a.companyId} `, `${a.companyId}x`, `'${a.companyId}'`]) {
      await asProbe(setting, async (tx) => {
        assert.deepEqual(await ids(tx, "leave_requests", "id"), [], JSON.stringify(setting));
        assert.deepEqual(await ids(tx, "leave_request_days", "request_id"), [], JSON.stringify(setting));
        assert.deepEqual(await ids(tx, "allowances", "user_id"), [], JSON.stringify(setting));
      });
    }
  });

  test("a company scope set after a cross-company one narrows the transaction to that company", async () => {
    await asProbe(null, async (tx) => {
      await scopeTransaction(tx, crossCompany(CROSS_COMPANY.background));
      assert.equal((await ids(tx, "leave_requests", "id")).length, 2);
      await scopeTransaction(tx, a.companyId);
      assert.deepEqual(await ids(tx, "leave_requests", "id"), [requestOf.a]);
    });
  });

  test("once the policies are forced, migrations refuse a transaction pooler and run over a direct connection", { skip: needsServer }, async () => {
    const { db } = firstRow((await t.client.unsafe("select current_database() as db")) as unknown as { db: string }[]);
    const url = new URL(process.env.TEST_DATABASE_URL as string);
    url.pathname = "/" + db;
    await t.db.execute(sql.raw("ALTER TABLE leave_requests FORCE ROW LEVEL SECURITY"));
    try {
      await assert.rejects(
        () => migrateDatabase(resolveDatabaseConfig({ DATABASE_URL: url.toString(), DATABASE_POOLER: "transaction" })),
        /need a direct connection/,
      );
      await migrateDatabase(resolveDatabaseConfig({ DATABASE_URL: url.toString(), DATABASE_POOLER: "none" }));
    } finally {
      await t.db.execute(sql.raw("ALTER TABLE leave_requests NO FORCE ROW LEVEL SECURITY"));
    }
  });

  test("an empty setting (a pooled connection after a scoped transaction) also sees nothing", async () => {
    await asProbe(null, async (tx) => {
      await tx.execute(sql`select set_config('app.company_id', '', true)`);
      await tx.execute(sql`select set_config('app.cross_company', '', true)`);
      assert.deepEqual(await ids(tx, "leave_requests", "id"), []);
    });
  });

  test("a named cross-company reason sees every company", async () => {
    await asProbe(
      null,
      async (tx) => assert.deepEqual((await ids(tx, "leave_requests", "id")).sort(), [requestOf.a, requestOf.b].sort()),
      CROSS_COMPANY.background,
    );
  });

  test("inTransaction records its company or its cross-company reason, for that transaction only", async () => {
    const ctx = createTestContext(t.db);
    const read = (tx: Transaction) =>
      executeRows<{ company: string | null; reason: string | null }>(
        tx,
        sql`select current_setting('app.company_id', true) as company, current_setting('app.cross_company', true) as reason`,
      ).then((r) => r[0]);
    assert.equal((await inTransaction(ctx, a.companyId, read))?.company, a.companyId);
    const cross = await inTransaction(ctx, crossCompany(CROSS_COMPANY.install), read);
    assert.equal(cross?.reason, CROSS_COMPANY.install);
    assert.ok(["", null].includes(cross?.company ?? null));
    const after = await t.db.transaction(read);
    assert.ok(["", null].includes(after?.company ?? null) && ["", null].includes(after?.reason ?? null), "the settings do not outlive the transaction");
  });
});
