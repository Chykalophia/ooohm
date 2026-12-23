/**
 * `scripts/seed.mts`, run the way the migrate service and `pnpm start:embedded` run it:
 * as its own process, on every start. It works on an embedded database in a temporary
 * directory (on either test mode), since a separate process can't share an in-memory one.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import type { EmbeddedConfig } from "@/db/config";
import { migrateDatabase, openEmbedded } from "@/db/connect";
import * as schema from "@/db/schema";
import type { Database } from "@/db/types";
import { toActor } from "@/domain/actor";
import { tombstoneEmail } from "@/modules/people/domain";
import { deletePerson } from "@/modules/people";
import { deactivatePerson } from "@/modules/people";
import { createTestContext, skip } from "./harness";
import { firstRow } from "../support/rows";
import { unwrapped } from "../support/unwrapped";

const SEED_EMAIL = "founder@example.org";
const TSX = path.resolve("node_modules/.bin/tsx");

let dir: string;
let config: EmbeddedConfig;

/** Runs the seed in a child process, as `pnpm db:seed` does, and returns its output. */
function runSeed(extraEnv: Record<string, string> = {}, args = ["scripts/seed.mts"]): string {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: `pglite:${dir}`, SEED_ADMIN_EMAIL: SEED_EMAIL };
  for (const key of ["OOOHM_DB", "OOOHM_DATA_DIR", "VERCEL", "VERCEL_ENV", "SEED_COMPANY_NAME", "SEED_ADMIN_NAME"]) delete env[key];
  Object.assign(env, extraEnv);
  if (!extraEnv.SEED_ON_DEPLOY) delete env.SEED_ON_DEPLOY;
  const run = spawnSync(TSX, ["--conditions=react-server", ...args], { env, encoding: "utf8" });
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 0, `the seed exits cleanly:\n${output}`);
  return output;
}

/** Opens the database between seed runs (the directory lock allows one process at a time). */
async function withDb<T>(work: (db: Database) => Promise<T>): Promise<T> {
  const handle = await openEmbedded(config, { purpose: "seed test" });
  try {
    return await work(handle.db);
  } finally {
    await handle.close();
  }
}

const admins = (db: Database) => db.select().from(schema.user).where(and(eq(schema.user.role, "admin"), eq(schema.user.isActive, true)));

describe("pnpm db:seed", { skip }, () => {
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "ooohm-seed-"));
    config = { kind: "embedded", dataDir: dir };
    const handle = await openEmbedded(config, { purpose: "seed test" });
    try {
      await migrateDatabase(config, { embedded: handle });
    } finally {
      await handle.close();
    }
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("never re-creates a first admin who was deleted, on any later start", async () => {
    runSeed({ VERCEL_ENV: "production" }, ["scripts/seed.mts", "--if-production"]);
    const founder = await withDb(async (db) => {
      const company = firstRow(await db.select().from(schema.companies));
      const first = firstRow(await admins(db));
      assert.equal(first.email, SEED_EMAIL, "the first run creates the seed admin");
      assert.equal(first.companyId, company.id);
      assert.equal((await db.select().from(schema.installation)).length, 1, "and closes /setup");
      return first;
    });

    // Re-running on a set-up instance changes nothing.
    runSeed();
    await withDb(async (db) => assert.deepEqual((await admins(db)).map((a) => a.id), [founder.id]));

    // A second admin removes the founder the documented way: deactivate, then delete.
    await withDb(async (db) => {
      const second = firstRow(
        await db
          .insert(schema.user)
          .values({ id: randomUUID(), email: "second@example.org", name: "Second Admin", emailVerified: true, companyId: founder.companyId, role: "admin" })
          .returning(),
      );
      const actor = toActor(second);
      assert.ok(actor);
      const ctx = createTestContext(db);
      await unwrapped(deactivatePerson(ctx, actor, founder.id));
      const outcome = await unwrapped(deletePerson(ctx, actor, founder.id, { mode: "records_kept", confirmName: founder.name }));
      assert.equal(outcome.outcome, "deleted");
      const row = firstRow(await db.select().from(schema.user).where(eq(schema.user.id, founder.id)));
      assert.equal(row.email, tombstoneEmail(founder.id), "the founder's address is gone");
    });

    // The next `docker compose up` (or `pnpm start:embedded`) seeds again.
    runSeed();
    await withDb(async (db) => {
      const byEmail = await db.select().from(schema.user).where(eq(schema.user.email, SEED_EMAIL));
      assert.deepEqual(byEmail, [], "the seed does not bring the deleted admin back");
      assert.deepEqual((await admins(db)).map((a) => a.email), ["second@example.org"]);
      assert.equal((await db.select().from(schema.companies)).length, 1);
    });

    // Only an operator's explicit SEED_ON_DEPLOY=force, for one run, seeds a set-up instance.
    assert.match(runSeed({ SEED_ON_DEPLOY: "force" }), /SEED_ON_DEPLOY=force/);
    await withDb(async (db) => assert.deepEqual((await admins(db)).map((a) => a.email).sort(), [SEED_EMAIL, "second@example.org"]));
  });
});
