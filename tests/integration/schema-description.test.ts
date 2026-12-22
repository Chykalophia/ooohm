import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { sql } from "drizzle-orm";
import { executeRows } from "@/db/rows";
import { describeSchema } from "../../scripts/schema-description.mts";
import { createTestDatabase, skip, type TestDatabase } from "./harness";

// Fitness F15 (ADR-0011): the scheduled live drift check (.github/workflows/live-drift.yml)
// describes a freshly migrated database and production with the same catalog queries and
// fails on any difference. These run the queries on both drivers, so a query that stops
// working is found on a pull request rather than at the next weekly run.

// In a transaction, as the workflow's script runs it: describeSchema empties search_path for
// that transaction only, so every name prints schema-qualified.
const describeDatabase = (t: TestDatabase) => t.db.transaction((tx) => describeSchema((query) => executeRows(tx, sql.raw(query))));

describe("live drift: the schema description", { skip }, () => {
  let first: TestDatabase;
  let second: TestDatabase;
  before(async () => {
    first = await createTestDatabase();
    second = await createTestDatabase();
  });
  after(async () => {
    await first?.drop();
    await second?.drop();
  });

  test("is the same for two databases built from the committed migrations", async () => {
    assert.equal(await describeDatabase(first), await describeDatabase(second));
  });

  test("covers tables, columns, constraints, indexes, enums, policies and the migrations table", async () => {
    const text = await describeDatabase(first);
    for (const expected of [
      /^table public\.leave_requests$/m,
      /^ {2}column company_id uuid not null$/m,
      /^ {2}constraint leave_requests_pkey PRIMARY KEY \(id\)$/m,
      /^ {2}CREATE INDEX .* ON public\.leave_requests USING btree/m,
      /^ {2}policy leave_requests_tenant_select permissive for select to public using \(/m,
      /^enum public\.leave_request_status$/m,
      /^table drizzle\.__drizzle_migrations$/m,
      /^sequence drizzle\.__drizzle_migrations_id_seq$/m,
      /^schema drizzle$/m,
    ]) {
      assert.match(text, expected);
    }
  });

  test("shows a column added by hand", async () => {
    await second.query`alter table companies add column hand_added text`;
    const [before, after] = [await describeDatabase(first), await describeDatabase(second)];
    assert.notEqual(before, after);
    assert.doesNotMatch(before, /hand_added/);
    assert.match(after, /^ {2}column hand_added text$/m);
    await second.query`alter table companies drop column hand_added`;
    assert.equal(await describeDatabase(second), before);
  });

  test("shows an index, a policy or a constraint changed by hand", async () => {
    const original = await describeDatabase(second);
    await second.query`create index hand_made_idx on companies (name)`;
    assert.match(await describeDatabase(second), /^ {2}CREATE INDEX hand_made_idx ON public\.companies/m);
    await second.query`drop index hand_made_idx`;
    await second.query`alter table companies add constraint hand_made_check check (length(name) > 0)`;
    assert.match(await describeDatabase(second), /^ {2}constraint hand_made_check CHECK/m);
    await second.query`alter table companies drop constraint hand_made_check`;
    await second.query`drop policy api_keys_tenant_delete on api_keys`;
    assert.doesNotMatch(await describeDatabase(second), /api_keys_tenant_delete/);
    assert.notEqual(await describeDatabase(second), original);
  });

  test("ignores whether row-level security is switched on, which pnpm db:rls changes, not a migration", async () => {
    // holidays is not one of the tables pnpm db:rls switches, so TEST_RLS=on leaves it alone.
    const original = await describeDatabase(first);
    await first.query`alter table holidays enable row level security`;
    await first.query`alter table holidays force row level security`;
    try {
      assert.equal(await describeDatabase(first), original);
    } finally {
      await first.query`alter table holidays no force row level security`;
      await first.query`alter table holidays disable row level security`;
    }
  });
});
