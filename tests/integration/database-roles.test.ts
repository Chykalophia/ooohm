import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { type EmbeddedClient, migrateDatabase, openEmbedded } from "@/db/connect";

/**
 * The grants of migration 0030 (ADR-0006), checked on throwaway PGlite databases, which
 * run real Postgres privilege checks under `SET ROLE`. Each database creates the roles
 * first, as a deployment does, and then migrates.
 */
async function open(roles: string[]) {
  const handle = await openEmbedded({ kind: "embedded", dataDir: "memory" }, { purpose: "roles test" });
  for (const role of roles) await handle.client.exec(`CREATE ROLE ${role}`);
  await migrateDatabase({ kind: "embedded", dataDir: "memory" }, { embedded: handle });
  return handle;
}

async function allowed(client: EmbeddedClient, role: string, statement: string): Promise<boolean> {
  await client.exec(`SET ROLE ${role}`);
  try {
    await client.exec(statement);
    return true;
  } catch (err) {
    assert.match(String(err), /permission denied|must be owner/, `${statement} failed for another reason`);
    return false;
  } finally {
    await client.exec("RESET ROLE");
  }
}

describe("database roles", () => {
  const handles: Awaited<ReturnType<typeof open>>[] = [];
  const track = async (roles: string[]) => {
    const h = await open(roles);
    handles.push(h);
    return h.client;
  };
  after(async () => {
    for (const h of handles) await h.close();
  });

  test("the app role reads and writes data but cannot change the schema", async () => {
    const client = await track(["ooohm_app", "ooohm_erasure"]);
    assert.equal(await allowed(client, "ooohm_app", "SELECT count(*) FROM companies"), true);
    assert.equal(await allowed(client, "ooohm_app", "DELETE FROM holidays"), true);
    assert.equal(await allowed(client, "ooohm_app", "CREATE TABLE sneaky (id int)"), false);
    assert.equal(await allowed(client, "ooohm_app", "DROP TABLE holidays"), false);
    assert.equal(await allowed(client, "ooohm_app", "ALTER TABLE holidays ADD COLUMN x int"), false);
  });

  test("with the erasure role present, the app role can add to audit_log but not change or remove rows", async () => {
    const client = await track(["ooohm_app", "ooohm_erasure"]);
    assert.equal(await allowed(client, "ooohm_app", "SELECT count(*) FROM audit_log"), true);
    assert.equal(await allowed(client, "ooohm_app", "UPDATE audit_log SET entity_type = 'x'"), false);
    assert.equal(await allowed(client, "ooohm_app", "DELETE FROM audit_log"), false);
    assert.equal(await allowed(client, "ooohm_app", "TRUNCATE audit_log"), false);
  });

  test("the erasure role may change audit_log and the rows around it, but still has no DDL", async () => {
    const client = await track(["ooohm_app", "ooohm_erasure"]);
    assert.equal(await allowed(client, "ooohm_erasure", "UPDATE audit_log SET entity_type = 'x'"), true);
    assert.equal(await allowed(client, "ooohm_erasure", "DELETE FROM audit_log"), true);
    assert.equal(await allowed(client, "ooohm_erasure", "DELETE FROM leave_requests"), true);
    assert.equal(await allowed(client, "ooohm_erasure", "CREATE TABLE sneaky (id int)"), false);
  });

  test("without an erasure role the app role keeps its rights on audit_log (one-role installs keep working)", async () => {
    const client = await track(["ooohm_app"]);
    assert.equal(await allowed(client, "ooohm_app", "UPDATE audit_log SET entity_type = 'x'"), true);
    assert.equal(await allowed(client, "ooohm_app", "DELETE FROM audit_log"), true);
  });

  test("roles created after the install already migrated get their rights on the next migration run", async () => {
    // Migration 0030 has already run (as a no-op) by the time the roles exist, and a migration
    // never runs twice: the grants must come from the migration run itself.
    const handle = await open([]);
    handles.push(handle);
    const client = handle.client;
    await client.exec("CREATE ROLE ooohm_app");
    assert.equal(await allowed(client, "ooohm_app", "SELECT count(*) FROM companies"), false);

    const roles = await migrateDatabase({ kind: "embedded", dataDir: "memory" }, { embedded: handle });

    assert.deepEqual(roles, { app: true, erasure: false });
    assert.equal(await allowed(client, "ooohm_app", "SELECT count(*) FROM companies"), true);
    assert.equal(await allowed(client, "ooohm_app", "DELETE FROM holidays"), true);
    assert.equal(await allowed(client, "ooohm_app", "UPDATE audit_log SET entity_type = 'x'"), true);

    await client.exec("CREATE ROLE ooohm_erasure");
    assert.deepEqual(await migrateDatabase({ kind: "embedded", dataDir: "memory" }, { embedded: handle }), { app: true, erasure: true });
    assert.equal(await allowed(client, "ooohm_erasure", "DELETE FROM audit_log"), true);
    assert.equal(await allowed(client, "ooohm_app", "UPDATE audit_log SET entity_type = 'x'"), false);
    assert.equal(await allowed(client, "ooohm_app", "DELETE FROM audit_log"), false);
  });

  test("a migration run reports which roles exist", async () => {
    const handle = await openEmbedded({ kind: "embedded", dataDir: "memory" }, { purpose: "roles test" });
    handles.push(handle);
    assert.deepEqual(await migrateDatabase({ kind: "embedded", dataDir: "memory" }, { embedded: handle }), { app: false, erasure: false });
  });

  test("tables a later migration creates are granted to the app role through default privileges", async () => {
    const client = await track(["ooohm_app", "ooohm_erasure"]);
    await client.exec("CREATE TABLE later_table (id int)");
    assert.equal(await allowed(client, "ooohm_app", "INSERT INTO later_table VALUES (1)"), true);
  });
});
