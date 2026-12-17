/**
 * Turns row-level security on or off for the tables the tenant policies protect (migration 0032,
 * fail-closed: a transaction sees only the company it names, or nothing; ADR-0004). Run it as the
 * owner: it connects over DATABASE_ADMIN_URL (else the migration URL).
 *
 *   pnpm db:rls on       enable on every protected table
 *   pnpm db:rls off      disable again (the policies stay)
 *   pnpm db:rls status   say which tables have it on
 *
 * `on` also FORCEs it, so the table owner is bound too: on a single-login deployment (no
 * DATABASE_ADMIN_URL) the app runs as the owner, and without FORCE the policies would not apply
 * to it at all. Superusers are always exempt; embedded PGlite has one, so this is a no-op there.
 * Migrations are DDL and unaffected; seed and import name their company or a cross-company reason.
 */
import { resolveDatabaseConfig } from "../src/db/config";
import { connectPostgres } from "../src/db/connect";
import { nonEmptyEnv } from "../src/lib/integration-env";

/** The tables the tenant policies protect. */
const TABLES = ["leave_requests", "leave_request_days", "allowances", "audit_log", "api_keys", "webhook_endpoints"] as const;

const mode = process.argv[2];
if (mode !== "on" && mode !== "off" && mode !== "status") {
  console.error("Usage: rls.mts on | off | status");
  process.exit(2);
}
const config = resolveDatabaseConfig(nonEmptyEnv(process.env));
if (config.kind !== "postgres") {
  console.log("Embedded PGlite runs as one superuser, which row-level security does not bind. Nothing to do.");
  process.exit(0);
}
if (mode === "on" && !config.rowLevelSecurity) {
  console.error(
    "Set DATABASE_RLS=on for the app first (and redeploy), then run this again. With row-level security on, " +
      "a read that names no company sees nothing; DATABASE_RLS=on makes every read name its company.",
  );
  process.exit(1);
}
const handle = connectPostgres({ ...config, prepare: true }, { url: config.migrationUrl, max: 1 });
try {
  const sql = handle.client;
  if (mode !== "status") {
    const change = mode === "on" ? "ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY" : "DISABLE ROW LEVEL SECURITY, NO FORCE ROW LEVEL SECURITY";
    for (const table of TABLES) await sql.unsafe(`ALTER TABLE ${table} ${change}`);
  }
  const rows = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
    select relname, relrowsecurity, relforcerowsecurity from pg_class where relname in ${sql(TABLES as unknown as string[])} and relkind = 'r' order by relname`;
  if (mode === "off") console.log("Row-level security is off. DATABASE_RLS=on can stay set or be removed; reads work either way.");
  for (const r of rows) console.log(`${r.relname}: row-level security ${r.relrowsecurity ? (r.relforcerowsecurity ? "on (forced)" : "on (not forced)") : "off"}`);
} finally {
  await handle.close();
}
