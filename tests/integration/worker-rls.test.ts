import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { resolveDatabaseConfig } from "@/db/config";
import * as schema from "@/db/schema";
import type { Database } from "@/db/types";
import type { WebhookFetch } from "@/lib/safe-fetch";
import { submitLeaveRequest } from "@/modules/leave";
import { createWebhookEndpoint, deliverDueWebhooks, dispatchOutboxBatch } from "@/modules/integrations";
import { scriptContext } from "/Users/peterkrzyzek/Development/ooohm/.claude/worktrees/arch-finish/scripts/script-context.mts";
import { seedCompany } from "/Users/peterkrzyzek/Development/ooohm/.claude/worktrees/arch-finish/tests/integration/fixtures";
import { createTestContext, createTestDatabase, needsServer, RLS_TABLES, skip, type TestDatabase } from "/Users/peterkrzyzek/Development/ooohm/.claude/worktrees/arch-finish/tests/integration/harness";
import { unwrapped } from "/Users/peterkrzyzek/Development/ooohm/.claude/worktrees/arch-finish/tests/support/unwrapped";

const T0 = new Date("2026-11-02T15:00:00Z");
const Q = String.fromCharCode(39);
const DQ = String.fromCharCode(34);

describe("the worker under DATABASE_RLS=on", { skip }, () => {
  let t: TestDatabase;
  let role = "";
  let client: postgres.Sql | undefined;
  let workerDb: Database;

  before(async () => {
    t = await createTestDatabase();
    if (t.embedded) return;
    const [{ db }] = (await t.client.unsafe("select current_database() as db")) as unknown as { db: string }[];
    role = "ooohm_worker_" + randomUUID().replaceAll("-", "").slice(0, 12);
    const password = randomUUID();
    await t.db.execute(sql.raw("create role " + role + " login password " + Q + password + Q));
    await t.db.execute(sql.raw("grant connect on database " + DQ + db + DQ + " to " + role));
    await t.db.execute(sql.raw("grant usage on schema public to " + role));
    await t.db.execute(sql.raw("grant select, insert, update, delete on all tables in schema public to " + role));
    await t.db.execute(sql.raw("grant usage, select on all sequences in schema public to " + role));
    for (const table of RLS_TABLES) await t.db.execute(sql.raw("alter table " + table + " enable row level security, force row level security"));
    const url = new URL(process.env.TEST_DATABASE_URL as string);
    url.pathname = "/" + db;
    url.username = role;
    url.password = password;
    client = postgres(url.toString(), { max: 3, onnotice: () => {} });
    workerDb = drizzle(client, { schema, casing: "snake_case" }) as unknown as Database;
  });
  after(async () => {
    await client?.end();
    await t?.drop();
    if (role) {
      const admin = postgres(process.env.TEST_DATABASE_URL as string, { max: 1, onnotice: () => {} });
      await admin.unsafe("drop role if exists " + role);
      await admin.end();
    }
  });

  test("pnpm worker delivers a due webhook once row-level security is on", { skip: needsServer }, async () => {
    const ctx = createTestContext(t.db, { now: T0 });
    const co = await seedCompany(t.db, { boss: { role: "admin" }, ana: { managerKey: "boss" } });
    await createWebhookEndpoint(ctx, co.people.boss, { url: "https://hooks.example.com/ooohm", description: "", eventTypes: ["leave.requested"] });
    await unwrapped(submitLeaveRequest(ctx, co.people.ana, { leaveTypeId: co.pto, startDate: "2026-11-09", endDate: "2026-11-09", dayPortion: "full", note: "" }));
    assert.equal((await dispatchOutboxBatch(ctx)).webhookDeliveries, 1);

    // The worker context exactly as scripts/worker.mts builds it (its env has DATABASE_RLS=on).
    const config = resolveDatabaseConfig({ DATABASE_URL: process.env.TEST_DATABASE_URL as string, DATABASE_RLS: "on" });
    const worker = scriptContext(workerDb, config, "worker", { secrets: ctx.secrets, webhookTargets: ctx.webhookTargets });
    const calls: string[] = [];
    const fetch: WebhookFetch = async (url) => {
      calls.push(url);
      return new Response("ok", { status: 200 });
    };
    const run = await deliverDueWebhooks(worker, { fetch });
    assert.equal(run.attempted, 1, "worker delivered nothing under row-level security (attempted " + run.attempted + ")");
    assert.equal(calls.length, 1);
  });
});
